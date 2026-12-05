// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

interface IForwardedFeeToken {
    function permit(address owner, address spender, uint256 value, uint256 deadline, uint8 v, bytes32 r, bytes32 s) external;
    function balanceOf(address account) external view returns (uint256);
    function approve(address spender, uint256 value) external returns (bool);
    function transferFrom(address from, address to, uint256 value) external returns (bool);
}

contract SponsoredPermitCall {
    bytes32 private constant DOMAIN_TYPEHASH = keccak256("EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)");
    bytes32 private constant USED_PAYMENT_SLOT = keccak256("satsrelay.sponsored-call.permit.used.v1");
    uint256 private constant MAX_S = 0x7fffffffffffffffffffffffffffffff5d576e7357a4501ddfe92f46681b20a0;

    error InvalidPayment();
    error InvalidSignature();
    error PaymentAlreadyUsed();
    error TransferFailed();

    struct SponsoredCall {
        address payer; address sponsor; address target; bytes32 dataHash;
        uint256 value; address feeToken; uint256 feeAmount; uint256 maxGasCost; uint256 gasOverhead; bytes32 id; uint256 deadline;
    }
    struct Trade { address inputToken; uint256 inputAmount; address outputToken; uint256 minimumOutput; bytes calldataToTarget; }
    bool private active;
    struct Permit { uint8 v; bytes32 r; bytes32 s; }

    bytes32 private constant CALL_TYPEHASH = keccak256("SponsoredCall(address payer,address sponsor,address target,bytes32 dataHash,uint256 value,address feeToken,uint256 feeAmount,uint256 maxGasCost,uint256 gasOverhead,bytes32 id,uint256 deadline)");
    event CallFeePaid(bytes32 indexed id, address indexed token, uint256 amount);
    event UnusedCallFee(bytes32 indexed id, address indexed token, uint256 amount);
    event CallSettled(bytes32 indexed id, address indexed payer, address indexed target);

    function relayCall(SponsoredCall calldata request, bytes calldata data, bytes calldata signature, Permit calldata permit, Permit calldata inputPermit) external {
        uint256 startGas = gasleft();
        if (active) revert InvalidPayment();
        active = true;
        if (msg.sender != request.sponsor || request.payer == request.sponsor || request.payer == address(0) ||
            request.target == address(this) || request.value != 0 || request.id == bytes32(0) ||
            block.timestamp > request.deadline || keccak256(data) != request.dataHash ||
            request.feeAmount == 0 || request.feeAmount > type(uint128).max ||
            request.maxGasCost == 0 || request.maxGasCost > type(uint128).max) revert InvalidPayment();
        _authorize(address(this), request.payer, request.id, keccak256(abi.encode(CALL_TYPEHASH, request)), signature);
        Trade memory trade = abi.decode(data, (Trade));
        IForwardedFeeToken token = IForwardedFeeToken(trade.inputToken);
        IForwardedFeeToken feeToken = IForwardedFeeToken(request.feeToken);
        bool combined = request.feeToken == trade.inputToken;
        if (trade.inputToken == trade.outputToken ||
            trade.inputAmount == 0 || trade.minimumOutput == 0) revert InvalidPayment();
        if (combined) {
            token.permit(request.payer, address(this), trade.inputAmount + request.feeAmount, request.deadline, permit.v, permit.r, permit.s);
        } else {
            token.permit(request.payer, address(this), trade.inputAmount, request.deadline, inputPermit.v, inputPermit.r, inputPermit.s);
            feeToken.permit(request.payer, address(this), request.feeAmount, request.deadline, permit.v, permit.r, permit.s);
        }
        uint256 initialInput = token.balanceOf(address(this));
        IForwardedFeeToken output = IForwardedFeeToken(trade.outputToken);
        uint256 initialOutput = output.balanceOf(request.payer);
        if (!token.transferFrom(request.payer, address(this), trade.inputAmount) ||
            token.balanceOf(address(this)) != initialInput + trade.inputAmount ||
            !token.approve(request.target, trade.inputAmount)) revert TransferFailed();
        (bool ok,) = request.target.call(trade.calldataToTarget);
        if (!ok || token.balanceOf(address(this)) != initialInput || !token.approve(request.target, 0) ||
            output.balanceOf(request.payer) - initialOutput < trade.minimumOutput) revert TransferFailed();
        uint256 gasCost = (startGas - gasleft() + request.gasOverhead) * tx.gasprice;
        if (gasCost > request.maxGasCost) revert InvalidPayment();
        uint256 fee = (request.feeAmount * gasCost + request.maxGasCost - 1) / request.maxGasCost;
        if (fee == 0 || !feeToken.transferFrom(request.payer, request.sponsor, fee)) revert TransferFailed();
        emit CallFeePaid(request.id, request.feeToken, fee);
        if (fee < request.feeAmount) emit UnusedCallFee(request.id, request.feeToken, request.feeAmount - fee);
        emit CallSettled(request.id, request.payer, request.target);
        active = false;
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
