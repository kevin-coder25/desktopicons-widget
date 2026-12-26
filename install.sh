#!/usr/bin/env bash
# Installs the Desktop Items Widget for the current user. No root needed.
#
#   ./install.sh               install or update
#   ./install.sh --uninstall   remove it
#
# Run from a copy of the repository it installs that copy. On its own it downloads the main branch.
set -euo pipefail
umask 022

UUID='desktopicons-widget@kevin.local'
REPO='kevin-coder25/desktopicons-widget'
FILES=(metadata.json stylesheet.css extension.js desktopModel.js dragDrop.js fileActions.js
    menu.js selection.js spatial.js widget.js)

BASE="${XDG_DATA_HOME:-$HOME/.local/share}/gnome-shell"
DEST="$BASE/extensions/$UUID"
WORK=''

say() { printf '%s\n' "$*"; }
warn() { printf 'Warning: %s\n' "$*" >&2; }
die() { printf 'Error: %s\n' "$*" >&2; exit 1; }

cleanup() {
    [[ -n $WORK ]] || return 0
    # Interrupted between the two moves in install_files: put the old version back.
    if [[ -d $WORK/old && ! -e $DEST ]]; then
        mv -- "$WORK/old" "$DEST" || { warn "the previous version is in $WORK/old"; return 0; }
    fi
    rm -rf -- "$WORK"
}

# edit_list KEY add|remove: puts the UUID in a list of GNOME Shell's settings, or takes it out.
edit_list() {
    local key=$1 action=$2 current item found=0
    local -a items=() quoted=()
    current=$(gsettings get org.gnome.shell "$key") || return 1
    mapfile -t items < <(grep -oE "'[^']*'" <<<"$current" || true)
    for item in "${items[@]}"; do
        if [[ $item == "'$UUID'" ]]; then
            found=1
            [[ $action == remove ]] && continue
        fi
        quoted+=("$item")
    done
    if [[ $action == add ]]; then
        [[ $found == 1 ]] && return 0
        quoted+=("'$UUID'")
    elif [[ $found == 0 ]]; then
        return 0
    fi
    local IFS=,
    gsettings set org.gnome.shell "$key" "[${quoted[*]}]"
}

check_system() {
    [[ $EUID -ne 0 ]] || die 'run this as your normal user, not with sudo.'
    command -v gsettings >/dev/null || die 'gsettings was not found. This widget needs GNOME.'
}

check_version() {
    local version supported
    command -v gnome-shell >/dev/null || die 'GNOME Shell was not found.'
    version=$(gnome-shell --version | grep -oE '[0-9]+' | head -n 1)
    supported=$(grep '"shell-version"' "$1/metadata.json" | grep -oE '[0-9]+' | tr '\n' ' ')
    [[ " $supported" == *" $version "* ]] ||
        die "you have GNOME Shell $version, but the widget supports: $supported"
    command -v nautilus >/dev/null ||
        warn 'Files (nautilus) was not found. Rename, trash, copy and paste need it.'
}

download() {
    say "Downloading $REPO ..." >&2
    command -v git >/dev/null || die 'git is needed to download the widget.'
    if command -v gh >/dev/null && gh auth status >/dev/null 2>&1; then
        gh repo clone "$REPO" "$WORK/source" -- --quiet --depth 1 --branch main >&2 ||
            die 'the download failed.'
    else
        GIT_TERMINAL_PROMPT=0 git clone --quiet --depth 1 --branch main \
            "https://github.com/$REPO.git" "$WORK/source" >&2 ||
            die 'the download failed. If the repository is private, run "gh auth login" first.'
    fi
}

install_files() {
    local source=$1 file
    # Only the files the widget needs, and never links that lead somewhere else.
    for file in "${FILES[@]}"; do
        [[ -f $source/$file && ! -L $source/$file ]] || die "$file is missing or is not a normal file."
    done
    grep -qF "\"uuid\": \"$UUID\"" "$source/metadata.json" || die 'metadata.json is for another extension.'

    mkdir -p -- "$BASE/extensions" "$WORK/new"
    for file in "${FILES[@]}"; do
        install -m 644 -- "$source/$file" "$WORK/new/$file"
    done
    # Swap whole folders, so that a failure never leaves a half-installed widget.
    [[ ! -e $DEST ]] || mv -- "$DEST" "$WORK/old"
    mv -- "$WORK/new" "$DEST"
}

do_install() {
    local source=''
    mkdir -p -- "$BASE"
    # Next to the destination, so that the moves are instant.
    WORK=$(mktemp -d "$BASE/.desktopicons-widget.XXXXXX")

    if [[ -n ${BASH_SOURCE[0]:-} && -f ${BASH_SOURCE[0]} ]]; then
        source=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd -P)
        grep -qsF "\"uuid\": \"$UUID\"" "$source/metadata.json" || source=''
    fi
    if [[ -z $source ]]; then
        download
        source="$WORK/source"
    fi
    check_version "$source"

    if [[ -L $DEST ]]; then
        # A developer's link. Replacing it would silently disconnect their working copy.
        [[ $(readlink -f -- "$DEST") == "$source" ]] ||
            die "$DEST is a link to another folder. Remove the link first, then run this again."
        say 'The widget is already linked to this folder, so no files were copied.'
    else
        install_files "$source"
        say "Installed in $DEST"
    fi

    # Written directly, because GNOME Shell only notices a new extension at the next login.
    if edit_list disabled-extensions remove && edit_list enabled-extensions add; then
        say 'Enabled.'
    else
        warn "could not enable it. After logging in again, run: gnome-extensions enable $UUID"
    fi
    [[ $(gsettings get org.gnome.shell disable-user-extensions) != true ]] ||
        warn 'extensions are switched off in GNOME. Turn them on in the Extensions app.'
    say 'Log out and back in to finish.'
}

do_uninstall() {
    edit_list enabled-extensions remove || warn 'could not remove it from the enabled extensions.'
    edit_list disabled-extensions remove || true
    if [[ -L $DEST ]]; then
        rm -- "$DEST"
        say 'Removed the link. The folder it led to was not touched.'
    elif [[ -d $DEST ]]; then
        rm -rf -- "$DEST"
        say "Removed $DEST"
    else
        say 'The widget is not installed.'
    fi
}

# Everything runs from here, so a partly downloaded script does nothing.
main() {
    trap cleanup EXIT
    trap 'exit 130' INT TERM
    case "${1:-}" in
        '') check_system; do_install ;;
        --uninstall) check_system; do_uninstall ;;
        -h | --help) say 'Usage: install.sh [--uninstall]' ;;
        *) die "unknown option: $1 (try --help)" ;;
    esac
}

main "$@"
