#!/usr/bin/env bash
# Install Flint on macOS (Apple Silicon, macOS 14 or later).
#
# Installs the latest STABLE release (GitHub's releases/latest). A prerelease is
# installed only when its tag is named with --version or FLINT_VERSION.
#
# Flint's macOS builds are not signed with an Apple Developer ID, so an app
# downloaded through a browser is quarantined and Gatekeeper reports it as
# "damaged". curl does not apply the quarantine attribute, so installing this
# way runs cleanly; xattr -cr afterwards is belt and braces. That also means
# Gatekeeper assesses nothing here, so the script verifies the download itself:
# it compares the SHA-256 of the .app.tar.gz with the digest GitHub publishes for
# that release asset, and installs nothing when they differ or when GitHub
# publishes no digest. The digest is GitHub's record of the uploaded file; this
# script cannot verify the minisign signature the in-app updater checks.
#
# Usage:
#   curl -fsSL https://raw.githubusercontent.com/joelst/flint/main/scripts/install-macos.sh | bash
#   curl -fsSL https://raw.githubusercontent.com/joelst/flint/main/scripts/install-macos.sh | bash -s -- --version v0.11.0
#   FLINT_VERSION=v0.11.0 bash install-macos.sh
#
# Environment:
#   FLINT_VERSION      Release tag to install instead of the latest stable release
#                      (--version overrides it). Needed to install a prerelease.
#   FLINT_INSTALL_DIR  Existing, writable directory that receives Flint.app
#                      (default /Applications).
#   GITHUB_TOKEN       Sent with GitHub API requests only, never with the
#                      download, to raise the API rate limit.
set -euo pipefail

REPO="joelst/flint"

usage() {
  echo "Usage: install-macos.sh [--version <release-tag>]"
  echo "Environment: FLINT_VERSION, FLINT_INSTALL_DIR (default /Applications), GITHUB_TOKEN"
}

fail() {
  echo "$1" >&2
  exit 1
}

# The token goes in a header read from stdin so it never appears in the process list.
api_get() {
  if [ -n "${GITHUB_TOKEN:-}" ]; then
    printf 'Authorization: Bearer %s\n' "$GITHUB_TOKEN" |
      curl -fsSL --proto '=https' -H 'Accept: application/vnd.github+json' -H @- "$1"
  else
    curl -fsSL --proto '=https' -H 'Accept: application/vnd.github+json' "$1"
  fi
}

# Prints, one per line: the release tag, its prerelease and draft flags ("false"
# only when the JSON says false), then the name, download URL and digest of the
# Apple silicon .app.tar.gz asset. A value that is not a string, or that holds a
# control character, comes back empty. Plain JavaScript only: the release JSON is
# passed as an argument and never reaches a shell or a file.
RELEASE_PARSER='
function text(value) {
  return typeof value === "string" && !/[\u0000-\u001f\u007f]/.test(value) ? value : "";
}
function flag(value) {
  return value === false ? "false" : "true";
}
function run(argv) {
  var release = JSON.parse(argv[0]);
  var assets = Array.isArray(release.assets) ? release.assets : [];
  var asset = {};
  for (var i = 0; i < assets.length; i++) {
    if (assets[i] && /^Flint.*aarch64\.app\.tar\.gz$/.test(text(assets[i].name))) {
      asset = assets[i];
      break;
    }
  }
  return [
    text(release.tag_name),
    flag(release.prerelease),
    flag(release.draft),
    text(asset.name),
    text(asset.browser_download_url),
    text(asset.digest)
  ].join("\n");
}
'

# Everything runs inside main, called on the last line, so a download that is cut
# short fails to parse instead of running a partial script.
main() {
  DEST="${FLINT_INSTALL_DIR:-/Applications}"
  REQUESTED_TAG="${FLINT_VERSION:-}"

  while [ "$#" -gt 0 ]; do
    case "$1" in
      --version)
        REQUESTED_TAG="${2:-}"
        [ -n "$REQUESTED_TAG" ] || { echo "--version needs a release tag, for example v0.10.0." >&2; exit 2; }
        shift 2
        ;;
      --version=*)
        REQUESTED_TAG="${1#--version=}"
        [ -n "$REQUESTED_TAG" ] || { echo "--version needs a release tag, for example v0.10.0." >&2; exit 2; }
        shift
        ;;
      -h | --help)
        usage
        exit 0
        ;;
      *)
        echo "Unknown option: $1" >&2
        usage >&2
        exit 2
        ;;
    esac
  done

  if [ -n "$REQUESTED_TAG" ]; then
    case "$REQUESTED_TAG" in
      v*) ;;
      *) REQUESTED_TAG="v$REQUESTED_TAG" ;;
    esac
    case "$REQUESTED_TAG" in
      *[!A-Za-z0-9._+-]*) fail "'$REQUESTED_TAG' is not a valid release tag." ;;
    esac
  fi

  ARCH="$(uname -m)"
  if [ "$ARCH" != "arm64" ]; then
    fail "Flint ships macOS builds for Apple Silicon (arm64) only; this Mac reports '$ARCH'."
  fi

  # The bundled libonnxruntime.dylib is built with minos 14.0, and the app declares
  # LSMinimumSystemVersion 14.0 — installing on an older macOS produces an app that
  # LaunchServices simply refuses to open. Fail here with a reason instead.
  DARWIN_MAJOR="$(uname -r | cut -d. -f1)"
  if [ "$DARWIN_MAJOR" -lt 23 ]; then
    fail "Flint requires macOS 14 (Sonoma) or later; this Mac reports macOS $(sw_vers -productVersion)."
  fi

  if [ ! -d "$DEST" ] || [ ! -w "$DEST" ]; then
    fail "The install directory '$DEST' is not a writable directory. Set FLINT_INSTALL_DIR to one."
  fi

  if [ -n "$REQUESTED_TAG" ]; then
    echo "Looking up Flint release $REQUESTED_TAG..."
    RELEASE_URL="https://api.github.com/repos/$REPO/releases/tags/$REQUESTED_TAG"
    LOOKUP_FAILURE="Could not look up Flint release $REQUESTED_TAG: the tag may not exist, GitHub may be unreachable, or its API rate limit may be exceeded (set GITHUB_TOKEN to raise it)."
  else
    echo "Looking up the latest stable Flint release..."
    RELEASE_URL="https://api.github.com/repos/$REPO/releases/latest"
    LOOKUP_FAILURE="Could not look up the latest stable Flint release: there may be none yet, GitHub may be unreachable, or its API rate limit may be exceeded (set GITHUB_TOKEN to raise it). To install a prerelease, name its tag with FLINT_VERSION=<tag> or --version <tag>."
  fi
  RELEASE_JSON="$(api_get "$RELEASE_URL")" || fail "$LOOKUP_FAILURE"

  FIELDS="$(osascript -l JavaScript -e "$RELEASE_PARSER" "$RELEASE_JSON" </dev/null)" ||
    fail "Could not read the release information GitHub returned."
  TAG="$(printf '%s\n' "$FIELDS" | sed -n '1p')"
  IS_PRERELEASE="$(printf '%s\n' "$FIELDS" | sed -n '2p')"
  IS_DRAFT="$(printf '%s\n' "$FIELDS" | sed -n '3p')"
  ASSET_NAME="$(printf '%s\n' "$FIELDS" | sed -n '4p')"
  ASSET_URL="$(printf '%s\n' "$FIELDS" | sed -n '5p')"
  ASSET_DIGEST="$(printf '%s\n' "$FIELDS" | sed -n '6p')"

  case "$TAG" in
    "" | *[!A-Za-z0-9._+-]*) fail "GitHub returned a release without a usable tag name." ;;
  esac
  if [ "$IS_DRAFT" != "false" ]; then
    fail "Release $TAG is a draft, not a published release."
  fi
  if [ -n "$REQUESTED_TAG" ]; then
    if [ "$IS_PRERELEASE" != "false" ]; then
      echo "NOTE: $TAG is a PRERELEASE (an evaluation build). Installing it because you named this tag."
    else
      echo "Installing Flint $TAG, the release you named."
    fi
  else
    if [ "$IS_PRERELEASE" != "false" ]; then
      fail "The latest release, $TAG, is a prerelease, so it is not installed by default. To install a prerelease, name its tag with FLINT_VERSION=$TAG or --version $TAG."
    fi
    echo "Installing Flint $TAG, the latest stable release."
  fi

  if [ -z "$ASSET_NAME" ] || [ -z "$ASSET_URL" ]; then
    fail "Release $TAG has no macOS Apple Silicon (aarch64) .app.tar.gz asset. Nothing was installed."
  fi
  case "$ASSET_URL" in
    "https://github.com/$REPO/releases/download/"*) ;;
    *) fail "Refusing to download $ASSET_NAME from outside https://github.com/$REPO/releases/download/. Nothing was installed." ;;
  esac

  EXPECTED=""
  case "$ASSET_DIGEST" in
    sha256:*) EXPECTED="$(printf '%s' "${ASSET_DIGEST#sha256:}" | tr 'A-F' 'a-f')" ;;
  esac
  case "$EXPECTED" in
    *[!0-9a-f]*) EXPECTED="" ;;
  esac
  if [ "${#EXPECTED}" -ne 64 ]; then
    fail "GitHub publishes no SHA-256 digest for $ASSET_NAME in $TAG, so the download cannot be verified. Nothing was installed."
  fi

  TMP="$(mktemp -d)"
  trap 'rm -rf "$TMP"' EXIT

  echo "Downloading $ASSET_URL"
  curl -fL --proto '=https' --progress-bar "$ASSET_URL" -o "$TMP/flint.app.tar.gz"

  ACTUAL="$(shasum -a 256 "$TMP/flint.app.tar.gz" | cut -d' ' -f1)" ||
    fail "Could not compute the SHA-256 of the download. Nothing was installed."
  if [ "$ACTUAL" != "$EXPECTED" ]; then
    fail "SHA-256 mismatch for $ASSET_NAME ($TAG): GitHub publishes $EXPECTED but the download hashes to $ACTUAL. Nothing was installed."
  fi
  echo "Verified SHA-256 $ACTUAL against the digest GitHub publishes for $ASSET_NAME."

  tar -xzf "$TMP/flint.app.tar.gz" -C "$TMP"

  APP="$(find "$TMP" -maxdepth 1 -name '*.app' -print -quit)"
  if [ -z "$APP" ]; then
    fail "The downloaded archive did not contain a .app bundle."
  fi
  APP_NAME="$(basename "$APP")"

  if [ -d "$DEST/$APP_NAME" ]; then
    echo "Replacing existing $DEST/$APP_NAME"
    rm -rf "${DEST:?}/${APP_NAME:?}"
  fi
  cp -R "$APP" "$DEST/"
  xattr -cr "$DEST/$APP_NAME" 2>/dev/null || true

  echo "Installed $DEST/$APP_NAME — launch it from Applications or Spotlight."
}

# A brace group is read whole before it runs, so a download cut off inside this line runs nothing
# (a bare "main" would run without the arguments).
{ main "$@"; }
