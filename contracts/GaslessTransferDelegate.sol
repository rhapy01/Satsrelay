// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

interface IERC20PermitTransfer {
    function permit(address owner, address spender, uint256 value, uint256 deadline, uint8 v, bytes32 r, bytes32 s) external;
    function transferFrom(address from, address to, uint256 amount) external returns (bool);
}

contract GaslessTransferDelegate {
    bytes32 private constant DOMAIN_TYPEHASH = keccak256("EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)");
    bytes32 private constant TRANSFER_TYPEHASH = keccak256("Transfer(address token,address recipient,uint256 amount,uint256 fee,uint256 nonce,uint256 deadline)");
    bytes32 private constant NAME_HASH = keccak256("Mezo Gasless Transfer");
    bytes32 private constant VERSION_HASH = keccak256("1");
    uint256 public constant FEE_VERSION = 2;
    address public immutable feeRecipient;
    address public immutable mezoToken;
    address public immutable musdToken;
    mapping(address => uint256) private nonces;

    constructor(address feeRecipient_, address mezoToken_, address musdToken_) {
        require(feeRecipient_ != address(0) && mezoToken_ != address(0) && musdToken_ != address(0), "zero configuration");
        require(mezoToken_ != musdToken_, "duplicate token");
        feeRecipient = feeRecipient_;
        mezoToken = mezoToken_;
        musdToken = musdToken_;
    }

    error InvalidToken();
    error InvalidRecipient();
    error InvalidAmount();
    error Expired();
    error InvalidSignature();
    error InvalidFee();
    error TokenTransferFailed();

    event GaslessTransfer(address indexed sender, address indexed token, address indexed recipient, uint256 amount, uint256 fee, uint256 nonce);

    function nonce(address owner) external view returns (uint256) {
        return nonces[owner];
    }

    function execute(
        address owner,
        address token,
        address recipient,
        uint256 amount,
        uint256 fee,
        uint256 deadline,
        bytes calldata signature,
        uint256 permitDeadline,
        uint8 v,
        bytes32 r,
        bytes32 s
    ) external {
        if (token != mezoToken && token != musdToken) revert InvalidToken();
        if (owner == address(0) || recipient == address(0) || recipient == address(this)) revert InvalidRecipient();
        if (amount == 0) revert InvalidAmount();
        if (msg.sender != feeRecipient || fee == 0) revert InvalidFee();
        if (block.timestamp > deadline || block.timestamp > permitDeadline) revert Expired();

        uint256 currentNonce = nonces[owner];
        bytes32 domain = keccak256(abi.encode(DOMAIN_TYPEHASH, NAME_HASH, VERSION_HASH, block.chainid, address(this)));
        bytes32 structHash = keccak256(abi.encode(TRANSFER_TYPEHASH, token, recipient, amount, fee, currentNonce, deadline));
        bytes32 digest = keccak256(abi.encodePacked("\x19\x01", domain, structHash));
        if (_recover(digest, signature) != owner) revert InvalidSignature();
        nonces[owner] = currentNonce + 1;

        IERC20PermitTransfer(token).permit(owner, address(this), amount + fee, permitDeadline, v, r, s);
        if (!IERC20PermitTransfer(token).transferFrom(owner, recipient, amount)) revert TokenTransferFailed();
        if (!IERC20PermitTransfer(token).transferFrom(owner, feeRecipient, fee)) revert TokenTransferFailed();
        emit GaslessTransfer(owner, token, recipient, amount, fee, currentNonce);
    }

    function _recover(bytes32 digest, bytes calldata signature) private pure returns (address signer) {
        if (signature.length != 65) return address(0);
        bytes32 r;
        bytes32 s;
        uint8 v;
        assembly {
            r := calldataload(signature.offset)
            s := calldataload(add(signature.offset, 32))
            v := byte(0, calldataload(add(signature.offset, 64)))
        }
        if (uint256(s) > 0x7fffffffffffffffffffffffffffffff5d576e7357a4501ddfe92f46681b20a0) return address(0);
        if (v < 27) v += 27;
        if (v != 27 && v != 28) return address(0);
        signer = ecrecover(digest, v, r, s);
    }
}
