# Changelog

Notable project changes are documented here. This project follows [Semantic Versioning](https://semver.org/) for source-preview release identifiers.

## [0.1.0-beta.1] - Unreleased

### Added

- Source-only public-preview documentation for contribution, conduct, support, security, and licensing.
- Full reachable-history scanning for secrets and internal-only references as part of the release gate.

### Changed

- Public package and repository metadata now use the Transactional Email Engine identity.
- Release documentation now states the supported Cloudflare and HubSpot path, best-effort GitHub Issues support, and inert-by-default sample behavior.

### Security

- Release remains blocked until an administrator verifies or enables an actual private vulnerability-reporting route and the exact candidate passes hosted CI and final review.
