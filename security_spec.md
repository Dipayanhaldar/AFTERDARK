# AFTERDARK Firestore Security Specification (Phase 0 TDD)

## 1. Data Invariants
1. **Strict PII Isolation**: `/users/{userId}` documents contain verified user PII (`email`, `displayName`) and may ONLY be read, created, updated, or deleted by the authenticated verified owner (`request.auth.uid == userId && request.auth.token.email_verified == true`). Collection listing (`list`) on `/users` is strictly denied.
2. **No Account Impersonation**: `UserProfile.uid`, `PrivateRoom.ownerUid`, and `EncryptedMessage.senderUid` MUST strictly match `request.auth.uid` on creation and remain immutable forever.
3. **Terminal Revocation Lock**: Once a `/rooms/{roomId}` document transitions to `status == 'revoked'`, NO subsequent update may revive or modify it.
4. **Master Gate Subcollection Enforcement**: Any write or read on `/rooms/{roomId}/messages/{messageId}` MUST evaluate `get(/databases/$(database)/documents/rooms/$(roomId)).data`, verifying that the room exists, `ownerUid == request.auth.uid`, and `status != 'revoked'`.
5. **Zero-Knowledge Ciphertext Only**: Every message stored in `/rooms/{roomId}/messages/{messageId}` MUST start with `AD_E2EE_V2:` or `AD_E2EE_V1:` and remain strictly within size limits (`<= 8192` chars).
6. **Temporal Integrity & Anti-Shadow-Fields**: All `createdAt` and `updatedAt` fields MUST equal `request.time`; all documents enforce `hasAll` + `hasOnly` on create and action-scoped `affectedKeys().hasOnly(...)` on update.

## 2. The "Dirty Dozen" Adversarial Payloads
1. **Unauthenticated User Profile Read**: `GET /users/victim_uid` with `auth = null` -> `PERMISSION_DENIED`.
2. **Cross-User PII Read**: `GET /users/victim_uid` signed in as `attacker_uid` -> `PERMISSION_DENIED`.
3. **Blanket User List Scraping**: `LIST /users` signed in as any verified user -> `PERMISSION_DENIED`.
4. **Unverified Email Write**: `CREATE /users/u1` with `email_verified: false` -> `PERMISSION_DENIED`.
5. **Identity Spoofing on Profile**: `CREATE /users/u1` as `u1` with payload `{ uid: "victim_uid", ... }` -> `PERMISSION_DENIED`.
6. **Shadow Field Injection on Profile**: `CREATE /users/u1` with extra ghost field `{ isAdmin: true, role: "superadmin" }` -> `PERMISSION_DENIED`.
7. **Timestamp Forgery on Room**: `CREATE /rooms/room_1` with client-backdated `createdAt: "2020-01-01T00:00:00Z"` instead of `request.time` -> `PERMISSION_DENIED`.
8. **ID Poisoning Attack**: `CREATE /rooms/invalid$id!with/symbols_and_1500_chars...` -> `PERMISSION_DENIED`.
9. **Revoked Room Resurrection (Terminal State Bypass)**: `UPDATE /rooms/room_1` from `status: "revoked"` back to `status: "active"` -> `PERMISSION_DENIED`.
10. **Owner Hijack on Room Update**: `UPDATE /rooms/room_1` attempting to mutate `ownerUid` or `channelId` -> `PERMISSION_DENIED`.
11. **Write Message Into Revoked Room (Master Gate Bypass)**: `CREATE /rooms/revoked_room/messages/m1` -> `PERMISSION_DENIED`.
12. **Plaintext / Oversized Message Value Poisoning**: `CREATE /rooms/active_room/messages/m2` with unencrypted plaintext `"hello"` or 20KB string -> `PERMISSION_DENIED`.
