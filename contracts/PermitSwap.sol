// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

interface ISwapPermitToken {
    function permit(address owner,address spender,uint256 value,uint256 deadline,uint8 v,bytes32 r,bytes32 s) external;
    function transferFrom(address owner,address to,uint256 value) external returns (bool);
    function balanceOf(address owner) external view returns (uint256);
    function approve(address spender,uint256 value) external returns (bool);
}

interface IMezoClRouter {
    struct Params {
        address tokenIn;
        address tokenOut;
        int24 tickSpacing;
        address recipient;
        uint256 deadline;
        uint256 amountIn;
        uint256 amountOutMinimum;
        uint160 sqrtPriceLimitX96;
    }
    function exactInputSingle(Params calldata params) external payable returns (uint256 amountOut);
}

interface IMezoBasicRouter {
    struct Route { address from; address to; bool stable; address factory; }
    function swapExactTokensForTokens(uint256 amountIn,uint256 minimum,Route[] calldata routes,address recipient,uint256 deadline) external returns (uint256[] memory);
}

contract PermitSwap {
    address private constant MEZO = 0x7B7c000000000000000000000000000000000001;
    address private constant MUSD = 0xdD468A1DDc392dcdbEf6db6e34E89AA338F9F186;
    address private constant ROUTER = 0x37cDd11919ec3860eaD9efB8673d7476E5326225;
    address private constant BASIC_ROUTER = 0x16A76d3cd3C1e3CE843C6680d6B37E9116b5C706;
    address private constant FACTORY = 0x83FE469C636C4081b87bA5b3Ae9991c6Ed104248;
    address private constant BTC = 0x7b7C000000000000000000000000000000000000;
    address private constant MUSDC = 0x04671C72Aab5AC02A03c1098314b1BB6B560c197;
    address private constant MUSDT = 0xeB5a5d39dE4Ea42C2Aa6A57EcA2894376683bB8E;
    bytes32 private constant DOMAIN = keccak256("EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)");
    bytes32 private constant ACTION = keccak256("Action(address payer,address sponsor,address target,bytes32 dataHash,address inputToken,uint256 inputAmount,address outputToken,uint256 minimumOutput,uint256 value,address feeToken,uint256 feeAmount,bytes32 id,uint256 deadline)");
    uint256 private constant MAX_S = 0x7fffffffffffffffffffffffffffffff5d576e7357a4501ddfe92f46681b20a0;
    mapping(address => mapping(bytes32 => bool)) private used;

    struct Action {
        address payer; address sponsor; address target; bytes32 dataHash;
        address inputToken; uint256 inputAmount; address outputToken; uint256 minimumOutput;
        uint256 value; address feeToken; uint256 feeAmount; bytes32 id; uint256 deadline;
    }
    struct Permit { uint8 v; bytes32 r; bytes32 s; }

    error InvalidSwap();
    error TokenOperationFailed();
    event ActionSettled(bytes32 indexed id,address indexed payer,address indexed target,uint256 outputAmount);
    event ServiceFeePaid(bytes32 indexed id,address indexed token,address indexed recipient,uint256 amount);

    function swap(Action calldata action, bytes calldata signature, Permit calldata inputPermit, Permit calldata feePermit) external {
        if (msg.sender != action.sponsor || msg.sender == action.payer || action.payer == address(0) ||
            action.value != 0 || action.inputAmount == 0 ||
            action.minimumOutput == 0 || action.id == bytes32(0) ||
            block.timestamp > action.deadline || used[action.payer][action.id] ||
            (action.feeAmount != 0 && action.feeToken != MEZO && action.feeToken != MUSD && action.feeToken != action.inputToken)) revert InvalidSwap();

        bytes memory data = _swapData(action);
        if (keccak256(data) != action.dataHash) revert InvalidSwap();
        bytes32 domain = keccak256(abi.encode(DOMAIN, keccak256("SatsRelay Sponsored Payment"), keccak256("2"), block.chainid, address(this)));
        bytes32 digest = keccak256(abi.encodePacked(hex"1901", domain, keccak256(abi.encode(ACTION, action))));
        if (_signer(digest, signature) != action.payer) revert InvalidSwap();
        used[action.payer][action.id] = true;

        bool sameToken = action.inputToken == action.feeToken;
        ISwapPermitToken input = ISwapPermitToken(action.inputToken);
        input.permit(action.payer, address(this), action.inputAmount + (sameToken ? action.feeAmount : 0),
            action.deadline, inputPermit.v, inputPermit.r, inputPermit.s);
        ISwapPermitToken fee = ISwapPermitToken(action.feeToken);
        if (action.feeAmount != 0 && !sameToken) {
            fee.permit(action.payer, address(this), action.feeAmount, action.deadline, feePermit.v, feePermit.r, feePermit.s);
        }
        uint256 beforeInput = input.balanceOf(address(this));
        if (!input.transferFrom(action.payer, address(this), action.inputAmount) ||
            !input.approve(action.target, action.inputAmount)) revert TokenOperationFailed();
        (bool success, bytes memory result) = action.target.call(data);
        if (!success) revert TokenOperationFailed();
        uint256 received;
        if (action.target == ROUTER) {
            received = abi.decode(result, (uint256));
        } else {
            uint256[] memory amounts = abi.decode(result, (uint256[]));
            received = amounts[amounts.length - 1];
        }
        if (received < action.minimumOutput || input.balanceOf(address(this)) != beforeInput || !input.approve(action.target, 0) ||
            (action.feeAmount != 0 && !fee.transferFrom(action.payer, action.sponsor, action.feeAmount))) revert TokenOperationFailed();
        if (action.feeAmount != 0) emit ServiceFeePaid(action.id, action.feeToken, action.sponsor, action.feeAmount);
        emit ActionSettled(action.id, action.payer, action.target, received);
    }

    function _swapData(Action calldata action) private pure returns (bytes memory) {
        address tokenIn = action.inputToken;
        address tokenOut = action.outputToken;
        if (action.target == ROUTER &&
            ((tokenIn == MEZO && tokenOut == MUSD) || (tokenIn == MUSD && tokenOut == MEZO))) {
            return abi.encodeCall(IMezoClRouter.exactInputSingle, (IMezoClRouter.Params(tokenIn, tokenOut, 200,
                action.payer, action.deadline, action.inputAmount, action.minimumOutput, 0)));
        }
        if (action.target != BASIC_ROUTER || tokenIn == tokenOut ||
            !_basicAsset(tokenIn) || !_basicAsset(tokenOut)) revert InvalidSwap();
        bool direct = tokenIn == MUSD || tokenOut == MUSD;
        IMezoBasicRouter.Route[] memory routes = new IMezoBasicRouter.Route[](direct ? 1 : 2);
        if (direct) {
            routes[0] = IMezoBasicRouter.Route(tokenIn, tokenOut, tokenIn != BTC && tokenOut != BTC, FACTORY);
        } else {
            routes[0] = IMezoBasicRouter.Route(tokenIn, MUSD, tokenIn != BTC, FACTORY);
            routes[1] = IMezoBasicRouter.Route(MUSD, tokenOut, tokenOut != BTC, FACTORY);
        }
        return abi.encodeCall(IMezoBasicRouter.swapExactTokensForTokens, (action.inputAmount, action.minimumOutput,
            routes, action.payer, action.deadline));
    }

    function _basicAsset(address token) private pure returns (bool) {
        return token == BTC || token == MUSD || token == MUSDC || token == MUSDT;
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
