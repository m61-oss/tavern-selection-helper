# Shared script and extension installation

Approved scope: both installations use one runtime and the existing
`m61SelectionHelper` user settings. Keep script filenames, JSON identity,
loader and legacy variable migration intact. Develop on dev only.

1. Add integration coverage for native message writes, active swipes and duplicate startup.
2. Extract the existing runtime into source modules without changing UI or matching.
3. Add script and extension adapters. Extension uses native context APIs and an
   QR settings button; its update action uses SillyTavern native version/update endpoints in the panel and requires a manual refresh after download.
4. Generate the existing script and full JSON deterministically from shared source.
5. Verify both entry points, shared data, cleanup and mobile panel regressions.
6. Publish dev and synchronize D:/SillyTavern/开发版; leave main untouched.
