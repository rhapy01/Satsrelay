// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

interface IVaultPermitToken {
    function permit(address owner,address spender,uint256 value,uint256 deadline,uint8 v,bytes32 r,bytes32 s) external;
    function transferFrom(address owner,address to,uint256 value) external returns (bool);
    function balanceOf(address owner) external view returns (uint256);
    function approve(address spender,uint256 value) external returns (bool);
}
interface IMezoVaultForwarder {
    struct Request { address from; address to; uint256 value; uint256 gas; uint256 nonce; bytes data; uint256 validUntilTime; }
    function execute(Request calldata req,bytes32 domain,bytes32 typeHash,bytes calldata suffix,bytes calldata signature) external payable returns (bool,bytes memory);
}
interface ISavingsVault {
    function deposit(uint256 amount) external;
    function withdraw(uint256 amount) external;
}
interface ILendingVault {
    function deposit(uint256 assets,address receiver) external returns (uint256);
    function redeem(uint256 shares,address receiver,address owner) external returns (uint256);
}

contract PermitVault {
    address private constant MEZO = 0x7B7c000000000000000000000000000000000001;
    address private constant MUSD = 0xdD468A1DDc392dcdbEf6db6e34E89AA338F9F186;
    address private constant MUSDC = 0x04671C72Aab5AC02A03c1098314b1BB6B560c197;
    address private constant SAVINGS = 0xb4D498029af77680cD1eF828b967f010d06C51CC;
    address private constant LENDING = 0x06291b67e3d7660240ab44Afc9a708d82b976a8B;
    address private constant FORWARDER = 0xE6F919e62c370Ef04EDF4cA5E2a901Ea1aa87085;
    uint256 private constant FORWARD_GAS = 550_000;
    bytes32 private constant DOMAIN = keccak256("EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)");
    bytes32 private constant ACTION = keccak256("Action(address payer,address sponsor,address target,bytes32 dataHash,address inputToken,uint256 inputAmount,address outputToken,uint256 minimumOutput,uint256 value,address feeToken,uint256 feeAmount,bytes32 id,uint256 deadline)");
    bytes32 private constant REQUEST = keccak256("ForwardRequest(address from,address to,uint256 value,uint256 gas,uint256 nonce,bytes data,uint256 validUntilTime)");
    uint256 private constant MAX_S = 0x7fffffffffffffffffffffffffffffff5d576e7357a4501ddfe92f46681b20a0;
    mapping(address => mapping(bytes32 => bool)) private used;

    struct Action {
        address payer; address sponsor; address target; bytes32 dataHash;
        address inputToken; uint256 inputAmount; address outputToken; uint256 minimumOutput;
        uint256 value; address feeToken; uint256 feeAmount; bytes32 id; uint256 deadline;
    }
    struct Permit { uint8 v; bytes32 r; bytes32 s; }

    error InvalidVaultAction();
    error VaultOperationFailed();
    event ActionSettled(bytes32 indexed id,address indexed payer,address indexed target,uint256 outputAmount);
    event ServiceFeePaid(bytes32 indexed id,address indexed token,address indexed recipient,uint256 amount);

    function run(Action calldata action,bytes calldata signature,Permit calldata inputPermit,Permit calldata feePermit,uint256 nonce,bytes calldata forwardSignature) external {
        if (msg.sender != action.sponsor || msg.sender == action.payer || action.payer == address(0) ||
            action.value != 0 || action.inputAmount == 0 || action.minimumOutput == 0 ||
            action.id == bytes32(0) || block.timestamp >= action.deadline || used[action.payer][action.id] ||
            (action.feeAmount != 0 && action.feeToken != MEZO && action.feeToken != MUSD && !(action.feeToken == MUSDC && action.inputToken == MUSDC))) revert InvalidVaultAction();
        bytes32 domain = keccak256(abi.encode(DOMAIN, keccak256("SatsRelay Sponsored Payment"), keccak256("2"), block.chainid, address(this)));
        if (_signer(keccak256(abi.encodePacked(hex"1901", domain, keccak256(abi.encode(ACTION, action)))), signature) != action.payer) revert InvalidVaultAction();
        used[action.payer][action.id] = true;

        bool savings = action.target == SAVINGS;
        bool withdraw = action.inputToken == SAVINGS;
        bool combined = !savings && action.inputToken == action.feeToken;
        uint256 previousOutput = IVaultPermitToken(action.outputToken).balanceOf(action.payer);
        if (!savings || !withdraw) {
            _permit(action, action.inputToken, savings ? SAVINGS : address(this),
                action.inputAmount + (combined ? action.feeAmount : 0), inputPermit);
        }
        if (action.feeAmount != 0 && !combined) _permit(action, action.feeToken, address(this), action.feeAmount, feePermit);

        if (savings) {
            _savings(action, withdraw, nonce, forwardSignature);
        } else {
            _lending(action);
        }
        uint256 received = IVaultPermitToken(action.outputToken).balanceOf(action.payer) - previousOutput;
        if (received < action.minimumOutput ||
            (action.feeAmount != 0 && !IVaultPermitToken(action.feeToken).transferFrom(action.payer, action.sponsor, action.feeAmount))) revert VaultOperationFailed();
        if (action.feeAmount != 0) emit ServiceFeePaid(action.id, action.feeToken, action.sponsor, action.feeAmount);
        emit ActionSettled(action.id, action.payer, action.target, received);
    }

    function _permit(Action calldata action,address token,address spender,uint256 value,Permit calldata permission) private {
        IVaultPermitToken(token).permit(action.payer, spender, value, action.deadline, permission.v, permission.r, permission.s);
    }

    function _savings(Action calldata action,bool withdraw,uint256 nonce,bytes calldata signature) private {
        if (withdraw ? action.outputToken != MUSD : action.inputToken != MUSD || action.outputToken != SAVINGS) revert InvalidVaultAction();
        bytes memory data = withdraw
            ? abi.encodeCall(ISavingsVault.withdraw, (action.inputAmount))
            : abi.encodeCall(ISavingsVault.deposit, (action.inputAmount));
        if (keccak256(data) != action.dataHash) revert InvalidVaultAction();
        bytes32 domain = keccak256(abi.encode(DOMAIN, keccak256("SatsRelay Vault"), keccak256("1"), block.chainid, FORWARDER));
        (bool success,) = IMezoVaultForwarder(FORWARDER).execute(
            IMezoVaultForwarder.Request(action.payer, SAVINGS, 0, FORWARD_GAS, nonce, data, action.deadline),
            domain, REQUEST, "", signature);
        if (!success) revert VaultOperationFailed();
    }

    function _lending(Action calldata action) private {
        if (action.target != LENDING) revert InvalidVaultAction();
        bool redeem = action.inputToken == LENDING && action.outputToken == MUSDC;
        if (!redeem && (action.inputToken != MUSDC || action.outputToken != LENDING)) revert InvalidVaultAction();
        bytes memory data = redeem
            ? abi.encodeCall(ILendingVault.redeem, (action.inputAmount, action.payer, address(this)))
            : abi.encodeCall(ILendingVault.deposit, (action.inputAmount, action.payer));
        if (keccak256(data) != action.dataHash) revert InvalidVaultAction();
        IVaultPermitToken token = IVaultPermitToken(action.inputToken);
        uint256 previous = token.balanceOf(address(this));
        if (!token.transferFrom(action.payer, address(this), action.inputAmount)) revert VaultOperationFailed();
        if (!redeem && !token.approve(LENDING, action.inputAmount)) revert VaultOperationFailed();
        (bool success,) = LENDING.call(data);
        if (!success || token.balanceOf(address(this)) != previous || (!redeem && !token.approve(LENDING, 0))) revert VaultOperationFailed();
    }

    function _signer(bytes32 digest, bytes calldata signature) private pure returns (address) {
        if (signature.length != 65) return address(0);
        bytes32 r; bytes32 s; uint8 v;
        assembly {
            r := calldataload(signature.offset)
            s := calldataload(add(signature.offset, 32))
            v := byte(0, calldataload(add(signature.offset, 64)))
        }
        if (v < 27) v += 27;
        if (uint256(s) > MAX_S || (v != 27 && v != 28)) return address(0);
        return ecrecover(digest, v, r, s);
    }
}
