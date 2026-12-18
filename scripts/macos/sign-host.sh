#!/bin/sh
# Signs the darwin-arm64 host executable for distribution, on a Mac: Developer ID, hardened runtime with the
# JIT entitlements Bun's engine needs (entitlements.plist beside this), then Apple's notarization.
#
#   scripts/macos/sign-host.sh <executable> <identity> [<notarytool keychain profile>]
#
# <identity>: "Developer ID Application: … (TEAMID)" from `security find-identity -v -p codesigning`, or - to sign
# ad hoc (a check of the signing only; Gatekeeper still refuses a quarantined file). Without a profile it does not
# notarize. Make a profile once with `xcrun notarytool store-credentials <profile>` (an App Store Connect API key
# or an app-specific password). A bare executable cannot be stapled: Gatekeeper looks the ticket up online.
# Signing changes the file, so its sum in SHA256SUMS must be made after this.
set -eu
exe=$1; identity=$2; profile=${3:-}
here=$(cd "$(dirname "$0")" && pwd)
codesign --force --options runtime --timestamp$([ "$identity" = - ] && echo =none) \
	--entitlements "$here/entitlements.plist" --sign "$identity" "$exe"
codesign --verify --strict -vv "$exe"
"$exe" --version
if [ -n "$profile" ]; then
	tmp=$(mktemp -d); trap 'rm -rf "$tmp"' EXIT
	ditto -c -k --keepParent "$exe" "$tmp/host.zip"
	xcrun notarytool submit "$tmp/host.zip" --keychain-profile "$profile" --wait
	spctl -a -vv -t exec "$exe"
fi
