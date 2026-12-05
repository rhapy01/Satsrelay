// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

interface IPaymentToken {
    function allowance(address owner, address spender) external view returns (uint256);
    function approve(address spender, uint256 value) external returns (bool);
    function balanceOf(address account) external view returns (uint256);
    function transfer(address recipient, uint256 value) external returns (bool);
}

contract SponsoredPayment {
    struct Payment {
        address payer;
        address sponsor;
        address token;
        address recipient;
        uint256 amount;
        address feeToken;
        uint256 feeAmount;
        bytes32 id;
        uint256 deadline;
    }

    struct Action {
        address payer;
        address sponsor;
        address target;
        bytes32 dataHash;
        address inputToken;
        uint256 inputAmount;
        address outputToken;
        uint256 minimumOutput;
        uint256 value;
        address feeToken;
        uint256 feeAmount;
        bytes32 id;
        uint256 deadline;
    }

    bytes32 private constant ACTION_TYPEHASH = keccak256("Action(address payer,address sponsor,address target,bytes32 dataHash,address inputToken,uint256 inputAmount,address outputToken,uint256 minimumOutput,uint256 value,address feeToken,uint256 feeAmount,bytes32 id,uint256 deadline)");
    bytes32 private constant DOMAIN_TYPEHASH = keccak256("EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)");
    bytes32 private constant PAYMENT_TYPEHASH = keccak256("Payment(address payer,address sponsor,address token,address recipient,uint256 amount,address feeToken,uint256 feeAmount,bytes32 id,uint256 deadline)");
    bytes32 private constant USED_PAYMENT_SLOT = keccak256("satsrelay.sponsored-payment.used.v1");
    uint256 private constant MAX_S = 0x7fffffffffffffffffffffffffffffff5d576e7357a4501ddfe92f46681b20a0;

    error InvalidPayment();
    error InvalidDelegation();
    error InvalidSignature();
    error PaymentAlreadyUsed();
    error TransferFailed();

    event PaymentSettled(bytes32 indexed id, address indexed payer, address indexed sponsor, address token, address recipient, uint256 amount);

    event ServiceFeePaid(bytes32 indexed id, address indexed token, address indexed recipient, uint256 amount);

    event ActionSettled(bytes32 indexed id, address indexed payer, address indexed target, uint256 outputAmount);

    function act(Action calldata action, bytes calldata data, bytes calldata signature) external {
        if (msg.sender != action.sponsor || action.payer == action.sponsor) revert InvalidPayment();
        if (action.payer.codehash != keccak256(abi.encodePacked(hex"ef0100", address(this)))) revert InvalidDelegation();
        uint256 output = SponsoredPayment(payable(action.payer)).executeAction(address(this), action, data, signature);
        emit ServiceFeePaid(action.id, action.feeToken, action.sponsor, action.feeAmount);
        emit ActionSettled(action.id, action.payer, action.target, output);
    }

    function executeAction(address gateway, Action calldata action, bytes calldata data, bytes calldata signature) external returns (uint256 output) {
        if (msg.sender != gateway || address(this) != action.payer || address(this) == gateway ||
            action.target.code.length == 0 || action.target == gateway || action.target == address(this) ||
            action.feeToken.code.length == 0 || action.feeAmount == 0 || action.minimumOutput == 0 ||
            action.id == bytes32(0) || block.timestamp > action.deadline ||
            keccak256(data) != action.dataHash) revert InvalidPayment();

        _authorize(gateway, action.payer, action.id, keccak256(abi.encode(ACTION_TYPEHASH, action)), signature);
        uint256 beforeOutput = _balance(action.outputToken);
        uint256 priorAllowance;
        if (action.inputToken != address(0)) {
            priorAllowance = IPaymentToken(action.inputToken).allowance(address(this), action.target);
            if (!IPaymentToken(action.inputToken).approve(action.target, 0) ||
                !IPaymentToken(action.inputToken).approve(action.target, action.inputAmount)) revert TransferFailed();
        }
        (bool ok,) = action.target.call{value: action.value}(data);
        if (!ok) revert TransferFailed();
        if (action.inputToken != address(0)) {
            if (!IPaymentToken(action.inputToken).approve(action.target, 0) ||
                (priorAllowance != 0 && !IPaymentToken(action.inputToken).approve(action.target, priorAllowance))) revert TransferFailed();
        }
        output = _balance(action.outputToken) - beforeOutput;
        if (output < action.minimumOutput) revert TransferFailed();
        if (!IPaymentToken(action.feeToken).transfer(action.sponsor, action.feeAmount)) revert TransferFailed();
    }

    function _balance(address token) private view returns (uint256) {
        return token == address(0) ? address(this).balance : IPaymentToken(token).balanceOf(address(this));
    }

    receive() external payable {}

    function pay(Payment calldata payment, bytes calldata signature) external {
        if (msg.sender != payment.sponsor || payment.payer == payment.sponsor) revert InvalidPayment();
        if (payment.payer.codehash != keccak256(abi.encodePacked(hex"ef0100", address(this)))) revert InvalidDelegation();
        SponsoredPayment(payable(payment.payer)).executePayment(address(this), payment, signature);
        if (payment.feeAmount != 0) emit ServiceFeePaid(payment.id, payment.feeToken, payment.sponsor, payment.feeAmount);
        emit PaymentSettled(payment.id, payment.payer, payment.sponsor, payment.token, payment.recipient, payment.amount);
    }

    function executePayment(address gateway, Payment calldata payment, bytes calldata signature) external {
        if (msg.sender != gateway || address(this) != payment.payer || address(this) == gateway ||
            payment.recipient == address(0) || payment.recipient == payment.payer ||
            payment.token.code.length == 0 || payment.amount == 0 || payment.id == bytes32(0) ||
            (payment.feeAmount != 0 && payment.feeToken.code.length == 0) ||
            block.timestamp > payment.deadline) revert InvalidPayment();

        _authorize(gateway, payment.payer, payment.id, keccak256(abi.encode(PAYMENT_TYPEHASH, payment)), signature);
        if (!IPaymentToken(payment.token).transfer(payment.recipient, payment.amount)) revert TransferFailed();
        if (payment.feeAmount != 0 && !IPaymentToken(payment.feeToken).transfer(payment.sponsor, payment.feeAmount)) revert TransferFailed();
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

        bytes32 slot = keccak256(abi.encode(id, USED_PAYMENT_SLOT));
        bool used;
        assembly { used := sload(slot) }
        if (used) revert PaymentAlreadyUsed();
        assembly { sstore(slot, 1) }
    }
}
