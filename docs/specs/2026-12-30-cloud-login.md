# Rumik Cloud login

The owner wants to connect without looking up the official backend URL.
Use the production site in [environment configuration](../features/env-config.md).
Only an omitted URL with an explicit key selects Cloud. If RUMIK_URL or the target profile points elsewhere, require an explicit URL. Never retry a key on another host.
Verification, permissions, sync, request count and storage stay unchanged.

## Backlog and validation

1. Verify with a mock transport that key-only login contacts Cloud and stores that profile,
   explicit sites win, empty URLs fail before network access and environment credentials stay paired.
2. Update help, the bundled skill and generated login commands. Test Cloud and custom sites in
   onboarding and run the full repository verification.
