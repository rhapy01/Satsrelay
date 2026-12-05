// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

interface IApprovalNft {
    function ownerOf(uint256 tokenId) external view returns (address);
    function getApproved(uint256 tokenId) external view returns (address);
    function isApprovedForAll(address owner, address operator) external view returns (bool);
}

contract ApprovalGasFunding {
    address private constant forwarder = 0x24fC6479fdB812A70832DAb7e4f9Bd80f46b257a;



    error InvalidApprovalFunding();
    event ApprovalGasFunded(address indexed owner, address indexed collection, uint256 indexed tokenId, address spender, uint256 amount);

    function isTrustedForwarder(address account) external view returns (bool) {
        return account == forwarder;
    }

    function fundApproval(address collection, uint256 tokenId, address spender) external payable {
        if (msg.sender != forwarder || msg.value == 0 || spender == address(0)) revert InvalidApprovalFunding();
        address owner;
        assembly { owner := shr(96, calldataload(sub(calldatasize(), 20))) }
        IApprovalNft nft = IApprovalNft(collection);
        if (nft.ownerOf(tokenId) != owner || nft.getApproved(tokenId) == spender || nft.isApprovedForAll(owner, spender)) {
            revert InvalidApprovalFunding();
        }
        (bool sent,) = owner.call{value: msg.value}("");
        if (!sent) revert InvalidApprovalFunding();
        emit ApprovalGasFunded(owner, collection, tokenId, spender, msg.value);
    }
}
