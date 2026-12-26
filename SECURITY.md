# Security policy

## Supported versions

Only the latest release receives security fixes.

## Reporting a vulnerability

Report privately through GitHub: open the **Security** tab of this repository and choose **Report a vulnerability**. Do not open a public issue or pull request for a vulnerability. Include the Flint version, your operating system, and the steps to reproduce.

## Trust boundaries

- The local OpenAI-compatible endpoint has no authentication. It binds to loopback by default; a non-loopback bind (for example `0.0.0.0`) is an explicit choice and exposes the endpoint to anyone who can reach the port.
- By default only loopback callers can make the gateway load a cached model; callers elsewhere can use models that are already loaded.
- Public web retrieval is opt-in per conversation, and each search query or host needs the user's approval. Search terms and requested URLs leave the device.
- Updates are verified against the updater public key embedded in the app before they install. The update manifest is read from the latest GitHub release.
- macOS builds are unsigned (no Apple Developer certificate), so Gatekeeper cannot vouch for them.
