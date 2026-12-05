// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

interface ICallFeeToken {
    function transfer(address recipient, uint256 amount) external returns (bool);
}

contract SponsoredCallGateway {
    bytes32 private constant DOMAIN_TYPEHASH = keccak256("EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)");
    bytes32 private constant USED_PAYMENT_SLOT = keccak256("satsrelay.sponsored-call.used.v1");
    uint256 private constant MAX_S = 0x7fffffffffffffffffffffffffffffff5d576e7357a4501ddfe92f46681b20a0;

    error InvalidPayment();
    error InvalidDelegation();
    error InvalidSignature();
    error PaymentAlreadyUsed();
    error TransferFailed();

    struct SponsoredCall {
        address payer; address sponsor; address target; bytes32 dataHash;
        uint256 value; address feeToken; uint256 feeAmount; uint256 maxGasCost; uint256 gasOverhead; bytes32 id; uint256 deadline;
    }

    bytes32 private constant CALL_TYPEHASH = keccak256("SponsoredCall(address payer,address sponsor,address target,bytes32 dataHash,uint256 value,address feeToken,uint256 feeAmount,uint256 maxGasCost,uint256 gasOverhead,bytes32 id,uint256 deadline)");
    event CallFeePaid(bytes32 indexed id, address indexed token, uint256 amount);
    event UnusedCallFee(bytes32 indexed id, address indexed token, uint256 amount);
    event CallSettled(bytes32 indexed id, address indexed payer, address indexed target);

    function relayCall(SponsoredCall calldata request, bytes calldata data, bytes calldata signature) external {
        if (msg.sender != request.sponsor || request.payer == request.sponsor) revert InvalidPayment();
        if (request.payer.codehash != keccak256(abi.encodePacked(hex"ef0100", address(this)))) revert InvalidDelegation();
        uint256 fee = SponsoredCallGateway(payable(request.payer)).executeCall(address(this), request, data, signature);
        emit CallFeePaid(request.id, request.feeToken, fee);
        if (fee < request.feeAmount) emit UnusedCallFee(request.id, request.feeToken, request.feeAmount - fee);
        emit CallSettled(request.id, request.payer, request.target);
    }

    function executeCall(address gateway, SponsoredCall calldata request, bytes calldata data, bytes calldata signature) external returns (uint256 fee) {
        uint256 startGas = gasleft();
        if (msg.sender != gateway || address(this) != request.payer || address(this) == gateway ||
            request.target == address(0) || request.target == gateway || request.target == address(this) ||
            request.id == bytes32(0) || block.timestamp > request.deadline ||
            keccak256(data) != request.dataHash) revert InvalidPayment();
        _authorize(gateway, request.payer, request.id, keccak256(abi.encode(CALL_TYPEHASH, request)), signature);
        if (request.feeAmount == 0 || request.feeAmount > type(uint128).max ||
            request.maxGasCost == 0 || request.maxGasCost > type(uint128).max ||
            request.feeToken.code.length == 0) revert InvalidPayment();
        (bool ok,) = request.target.call{value: request.value}(data);
        if (!ok) revert TransferFailed();
        uint256 gasCost = (startGas - gasleft() + request.gasOverhead) * tx.gasprice;
        if (gasCost > request.maxGasCost) revert InvalidPayment();
        fee = (request.feeAmount * gasCost + request.maxGasCost - 1) / request.maxGasCost;
        if (fee == 0 || !ICallFeeToken(request.feeToken).transfer(request.sponsor, fee)) revert TransferFailed();
    }

    receive() external payable {}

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
