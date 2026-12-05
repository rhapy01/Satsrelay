// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

interface ISmartAccountToken {
    function transfer(address recipient, uint256 amount) external returns (bool);
}

contract SatsRelaySmartAccount {
    address immutable factory = msg.sender;

    address public immutable owner;

    constructor(address owner_) { owner = owner_; }

    error InvalidExecution();

    function execute(address target, uint256 value, bytes calldata data) external {
        if (msg.sender != factory && msg.sender != owner) revert InvalidExecution();
        (bool ok,) = target.call{value: value}(data);
        if (!ok) revert InvalidExecution();
    }

    function payFee(address token, address sponsor, uint256 amount) external {
        if (msg.sender != factory || !ISmartAccountToken(token).transfer(sponsor, amount)) revert InvalidExecution();
    }

    receive() external payable {}
}

contract SponsoredSmartAccountFactory {
    bytes32 private constant DOMAIN_TYPEHASH = keccak256("EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)");
    bytes32 private constant USED_PAYMENT_SLOT = keccak256("satsrelay.smart-account.used.v1");
    uint256 private constant MAX_S = 0x7fffffffffffffffffffffffffffffff5d576e7357a4501ddfe92f46681b20a0;

    error InvalidPayment();
    error InvalidSignature();
    error PaymentAlreadyUsed();
    struct SponsoredCall {
        address payer; address sponsor; address target; bytes32 dataHash;
        uint256 value; address feeToken; uint256 feeAmount; uint256 maxGasCost; uint256 gasOverhead; bytes32 id; uint256 deadline;
    }
    bytes32 private constant CALL_TYPEHASH = keccak256("SponsoredCall(address payer,address sponsor,address target,bytes32 dataHash,uint256 value,address feeToken,uint256 feeAmount,uint256 maxGasCost,uint256 gasOverhead,bytes32 id,uint256 deadline)");
    event CallFeePaid(bytes32 indexed id, address indexed token, uint256 amount);
    event UnusedCallFee(bytes32 indexed id, address indexed token, uint256 amount);
    event CallSettled(bytes32 indexed id, address indexed payer, address indexed target);


    function accountOf(address owner) public view returns (address) {
        return address(uint160(uint256(keccak256(abi.encodePacked(
            hex"ff", address(this), bytes32(uint256(uint160(owner))), keccak256(abi.encodePacked(type(SatsRelaySmartAccount).creationCode, abi.encode(owner)))
        )))));
    }

    function deployAccount(address owner) public returns (address account) {
        if (owner == address(0)) revert InvalidPayment();
        account = accountOf(owner);
        if (account.code.length == 0) new SatsRelaySmartAccount{salt: bytes32(uint256(uint160(owner)))}(owner);
    }

    function relayCall(SponsoredCall calldata request, bytes calldata data, bytes calldata signature) external {
        uint256 startGas = gasleft();
        address account = accountOf(request.payer);
        if (msg.sender != request.sponsor || request.payer == address(0) || request.payer == request.sponsor ||
            request.target == address(this) || request.target == account || request.id == bytes32(0) ||
            block.timestamp > request.deadline || keccak256(data) != request.dataHash ||
            request.feeAmount == 0 || request.feeAmount > type(uint128).max ||
            request.maxGasCost == 0 || request.maxGasCost > type(uint128).max ||
            request.feeToken.code.length == 0) revert InvalidPayment();
        _authorize(address(this), request.payer, request.id, keccak256(abi.encode(CALL_TYPEHASH, request)), signature);
        deployAccount(request.payer);
        SatsRelaySmartAccount(payable(account)).execute(request.target, request.value, data);

        uint256 gasCost = (startGas - gasleft() + request.gasOverhead) * tx.gasprice;
        if (gasCost > request.maxGasCost) revert InvalidPayment();
        uint256 fee = (request.feeAmount * gasCost + request.maxGasCost - 1) / request.maxGasCost;
        if (fee == 0) revert InvalidPayment();
        SatsRelaySmartAccount(payable(account)).payFee(request.feeToken, request.sponsor, fee);
        emit CallFeePaid(request.id, request.feeToken, fee);
        if (fee < request.feeAmount) emit UnusedCallFee(request.id, request.feeToken, request.feeAmount - fee);
        emit CallSettled(request.id, request.payer, request.target);
    }

    function _authorize(address gateway, address payer, bytes32 id, bytes32 structHash, bytes calldata signature) private {
        bytes32 domain = keccak256(abi.encode(DOMAIN_TYPEHASH, keccak256("SatsRelay Sponsored Payment"), keccak256("2"), block.chainid, gateway));
        bytes32 digest = keccak256(abi.encodePacked(hex"1901", domain, structHash));
        if (signature.length != 65) revert InvalidSignature();
        bytes32 r;
        bytes32 s;
        uint8 v;
        assembly {
            r := calldataload(signature.offset)
            s := calldataload(add(signature.offset, 32))
            v := byte(0, calldataload(add(signature.offset, 64)))
        }
        if (v < 27) v += 27;
        if (uint256(s) > MAX_S || (v != 27 && v != 28) ||
            ecrecover(digest, v, r, s) != payer) revert InvalidSignature();

        bytes32 slot = keccak256(abi.encode(payer, id, USED_PAYMENT_SLOT));
        bool used;
        assembly { used := sload(slot) }
        if (used) revert PaymentAlreadyUsed();
        assembly { sstore(slot, 1) }
    }
}
