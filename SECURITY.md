# Security policy

## Supported versions

Only the latest release gets fixes.

## Reporting a vulnerability

Please do not open a public issue. Use GitHub's private reporting instead: **Security → Report a
vulnerability** on this repository. You will get an answer as soon as possible, and a fix release
when the report is confirmed.

Useful details: the version, the delivery mode (Home Assistant app or standalone service), what an
attacker needs (network access to the broker, to the stick's ser2net port…) and what they can do.

## Scope

- The program, the Home Assistant app image and the standalone installer of this repository.
- Not in scope: the MQTT broker, Home Assistant, ser2net and the EnOcean radio itself (EnOcean
  telegrams of this profile are not encrypted: anyone in radio range can listen, and a paired
  sender ID can be imitated).

Release images are signed with Cosign (keyless, GitHub OIDC); see [docs/architecture.md](docs/architecture.md).
