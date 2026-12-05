// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

interface IPaymasterToken {
    function transfer(address to, uint256 amount) external returns (bool);
    function transferFrom(address from, address to, uint256 amount) external returns (bool);
}

interface IPaymasterEntryPoint {
    function depositTo(address account) external payable;
    function addStake(uint32 unstakeDelaySec) external payable;
    function unlockStake() external;
    function withdrawStake(address payable to) external;
    function withdrawTo(address payable to, uint256 amount) external;
}

contract SatsRelayTokenPaymaster {
    struct PackedUserOperation {
        address sender;
        uint256 nonce;
        bytes initCode;
        bytes callData;
        bytes32 accountGasLimits;
        uint256 preVerificationGas;
        bytes32 gasFees;
        bytes paymasterAndData;
        bytes signature;
    }

    struct Quote {
        address token;
        uint128 maximumTokenCharge;
        uint128 maximumGasCost;
        uint128 settlementBudget;
        uint48 validUntil;
        bytes32 project;
    }

    address public constant ENTRY_POINT = 0x0000000071727De22E5E9d8BAf0edAc6f37da032;
    uint256 public constant REFUND_DELAY = 1 days;
    uint256 private constant MAX_S = 0x7fffffffffffffffffffffffffffffff5d576e7357a4501ddfe92f46681b20a0;

    address public immutable owner;
    address public immutable signer;
    address public immutable mezo;
    address public immutable musd;
    mapping(address wallet => mapping(address token => uint256 amount)) public credit;

    struct Reservation {
        address payer;
        Quote quote;
    }

    mapping(bytes32 operation => Reservation) public reservations;

    error Unauthorized();
    error InvalidQuote();
    error TransferFailed();
    event TokenFeeSettled(bytes32 indexed operation, bytes32 indexed project, address indexed payer,
        address token, uint256 charged, uint256 refund);

    constructor(address initialSigner, address mezoToken, address musdToken) {
        if (initialSigner == address(0) || mezoToken.code.length == 0 || musdToken.code.length == 0 ||
            mezoToken == musdToken) revert InvalidQuote();
        owner = msg.sender;
        signer = initialSigner;
        mezo = mezoToken;
        musd = musdToken;
    }

    modifier onlyOwner() {
        if (msg.sender != owner) revert Unauthorized();
        _;
    }

    function deposit() external payable {
        IPaymasterEntryPoint(ENTRY_POINT).depositTo{value: msg.value}(address(this));
    }

    function addStake(uint32 delay) external payable onlyOwner {
        IPaymasterEntryPoint(ENTRY_POINT).addStake{value: msg.value}(delay);
    }

    function unlockStake() external onlyOwner { IPaymasterEntryPoint(ENTRY_POINT).unlockStake(); }

    function withdrawStake() external onlyOwner {
        IPaymasterEntryPoint(ENTRY_POINT).withdrawStake(payable(owner));
    }

    function withdrawDeposit(uint256 amount) external onlyOwner {
        IPaymasterEntryPoint(ENTRY_POINT).withdrawTo(payable(owner), amount);
    }

    function validatePaymasterUserOp(PackedUserOperation calldata op, bytes32 opHash, uint256 maxCost)
        external returns (bytes memory context, uint256 validationData)
    {
        if (msg.sender != ENTRY_POINT) revert Unauthorized();
        bytes calldata data = op.paymasterAndData;
        if (data.length != 52 + 192 + 65) revert InvalidQuote();
        Quote memory quote = abi.decode(data[52:244], (Quote));
        if ((quote.token != mezo && quote.token != musd) || quote.validUntil == 0 || quote.project == bytes32(0) ||
            quote.maximumTokenCharge == 0 || uint256(quote.maximumGasCost) + quote.settlementBudget > type(uint128).max || maxCost == 0 || maxCost > quote.maximumGasCost) revert InvalidQuote();

        bytes32 operation = keccak256(abi.encode(op.sender, op.nonce, keccak256(op.initCode),
            keccak256(op.callData), op.accountGasLimits, op.preVerificationGas, op.gasFees, bytes32(data[20:52])));
        bytes32 digest = keccak256(abi.encode(block.chainid, address(this), operation, quote));
        if (_recover(digest, data[244:]) != signer) return ("", 1);
        if (reservations[opHash].payer != address(0)) revert InvalidQuote();
        reservations[opHash] = Reservation(op.sender, quote);
        if (!IPaymasterToken(quote.token).transferFrom(op.sender, address(this), quote.maximumTokenCharge)) {
            revert TransferFailed();
        }
        return ("", uint256(quote.validUntil) << 160);
    }

    // The operator reads the final UserOperationEvent before settling.
    function settle(bytes32 opHash, uint256 actualGasCost) external onlyOwner {
        Reservation memory reservation = reservations[opHash];
        if (reservation.payer == address(0) || block.timestamp >= uint256(reservation.quote.validUntil) + REFUND_DELAY ||
            actualGasCost > reservation.quote.maximumGasCost) revert InvalidQuote();
        _finalize(opHash, reservation, actualGasCost);
    }

    function releaseExpired(bytes32 opHash) external {
        Reservation memory reservation = reservations[opHash];
        if (reservation.payer == address(0) || block.timestamp < uint256(reservation.quote.validUntil) + REFUND_DELAY) {
            revert InvalidQuote();
        }
        _finalize(opHash, reservation, 0);
    }

    function postOp(uint8, bytes calldata, uint256, uint256) external view {
        if (msg.sender != ENTRY_POINT) revert Unauthorized();
    }

    function _finalize(bytes32 opHash, Reservation memory reservation, uint256 billable) private {
        delete reservations[opHash];
        address payer = reservation.payer;
        Quote memory quote = reservation.quote;
        uint256 maximumBillable = uint256(quote.maximumGasCost) + quote.settlementBudget;
        uint256 charged = billable == 0 ? 0 :
            ((billable + quote.settlementBudget) * quote.maximumTokenCharge + maximumBillable - 1) / maximumBillable;
        uint256 refund = quote.maximumTokenCharge - charged;
        credit[owner][quote.token] += charged;
        if (refund != 0) {
            try IPaymasterToken(quote.token).transfer{gas: 80_000}(payer, refund) returns (bool refunded) {
                if (!refunded) credit[payer][quote.token] += refund;
            } catch {
                credit[payer][quote.token] += refund;
            }
        }
        emit TokenFeeSettled(opHash, quote.project, payer, quote.token, charged, refund);
    }

    function claim(address token) external {
        uint256 amount = credit[msg.sender][token];
        if (amount == 0) return;
        credit[msg.sender][token] = 0;
        if (!IPaymasterToken(token).transfer(msg.sender, amount)) revert TransferFailed();
    }

    function _recover(bytes32 digest, bytes calldata signature) private pure returns (address) {
        uint8 v = uint8(signature[64]);
        bytes32 s = bytes32(signature[32:64]);
        if (uint256(s) > MAX_S || (v != 27 && v != 28)) return address(0);
        return ecrecover(digest, v, bytes32(signature[:32]), s);
    }
}
