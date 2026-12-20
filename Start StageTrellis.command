#!/bin/bash
# Double-click this file on a Mac to start StageTrellis.
cd "$(dirname "$0")" || exit 1

if ! command -v node >/dev/null 2>&1; then
  echo ""
  echo "  Node.js is not installed yet."
  echo "  Opening the download page. Install the version marked LTS,"
  echo "  then double-click this file again."
  echo ""
  open "https://nodejs.org"
  read -r -p "  Press Return to close this window. "
  exit 1
fi

if ! command -v npm >/dev/null 2>&1; then
  echo "  npm was not found. Reinstall the LTS version of Node.js with npm."
  read -r -p "  Press Return to close this window. "
  exit 1
fi

setup_failed() {
  echo "  Setup did not finish. Check the message above and your internet connection."
  read -r -p "  Press Return to close this window. "
  exit 1
}

node build/check-runtime.js
case $? in
  0) ;;
  2)
    echo "  Installing missing or updated StageTrellis packages..."
    npm install --omit=dev --no-audit --no-fund || setup_failed
    node build/check-runtime.js || setup_failed
    ;;
  *) setup_failed ;;
esac

if npm start; then exit 0; fi

echo ""
echo "  StageTrellis stopped unexpectedly. The message above says why."
read -r -p "  Press Return to close this window. "
exit 1
