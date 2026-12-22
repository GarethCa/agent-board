#!/bin/zsh
# Regenerates the PNGs in png/ that are straight renders of one SVG in svg/, with headless Google Chrome
# (transparent background, 1x). Run from anywhere: brand/regenerate.sh
#
# Not covered, because they are composed scenes with the mark placed in them: png/app-icon/icon-1024-macos-padded.png
# (svg/mark.svg at 824 px, at 100,100, over a soft shadow), png/lockup-horizontal.png and
# png/github/readme-hero.png. The social preview is social-preview.html, with the README's board screenshot in it: run
# this again when that screenshot changes, after `pnpm install` (its font is the app's). favicon.ico is rebuilt from the 16, 32 and 48 px favicons.
set -e
B=${0:A:h}
CHROME=${CHROME:-"/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"}
TMP=$(mktemp -d)
trap 'rm -r -- "$TMP"' EXIT

render() { # render <svg> <px> <out.png>
  print "<html><body style=\"margin:0;background:transparent\"><img src=\"file://$B/svg/$1\" style=\"width:$2px;height:$2px;display:block\"></body></html>" >"$TMP/page.html"
  "$CHROME" --headless=new --disable-gpu --hide-scrollbars --default-background-color=00000000 \
    --window-size=$2,$2 --force-device-scale-factor=1 --allow-file-access-from-files \
    --screenshot="$B/png/$3" "file://$TMP/page.html" >/dev/null 2>&1
}

for n in 16 32 64 128 256 512 1024; do render mark.svg $n app-icon/icon-$n.png; done
render mark-dark.svg 1024 app-icon/icon-dark-1024.png
for way in blue dark; do
  for state in needs working quiet; do render mark-$way-$state.svg 1024 dock-states/dock-$way-$state-1024.png; done
done
for n in 16 32 48; do render favicon.svg $n favicon/favicon-$n.png; done
for n in 180 192 512; do render mark.svg $n favicon/favicon-$n.png; done
render avatar.svg 500 github/avatar-500.png
for way in blue green plum warm bold dark; do render mark-$way-needs.svg 512 colourways/$way-512.png; done
render menubar-template.svg 18 menubar/menubarTemplate.png
render menubar-template.svg 36 menubar/menubarTemplate@2x.png
magick "$B/png/favicon/favicon-16.png" "$B/png/favicon/favicon-32.png" "$B/png/favicon/favicon-48.png" "$B/favicon.ico"

"$CHROME" --headless=new --disable-gpu --hide-scrollbars --window-size=1280,640 --force-device-scale-factor=1 \
  --allow-file-access-from-files --screenshot="$B/png/github/social-preview-1280x640.png" "file://$B/social-preview.html" >/dev/null 2>&1
