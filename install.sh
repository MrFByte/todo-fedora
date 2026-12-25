#!/usr/bin/env bash
set -euo pipefail

UUID="todo-fedora@local"
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
EXT_DIR="${XDG_DATA_HOME:-$HOME/.local/share}/gnome-shell/extensions"
DATA_DIR="${XDG_DATA_HOME:-$HOME/.local/share}/fedora-tasks"
TARGET="$EXT_DIR/$UUID"

mkdir -p "$EXT_DIR" "$DATA_DIR"

if [ -L "$TARGET" ]; then
    ln -sfn "$ROOT/extension" "$TARGET"
elif [ -e "$TARGET" ]; then
    echo "error: $TARGET exists and is not a symlink; remove it first." >&2
    exit 1
else
    ln -s "$ROOT/extension" "$TARGET"
fi
chmod +x "$ROOT/mcp_server.py"
glib-compile-schemas "$ROOT/extension/schemas"

echo "Extension linked: $TARGET -> $ROOT/extension"
echo "Data directory:   $DATA_DIR"
echo
echo "Next: log out and back in, then run:"
echo "  gnome-extensions enable $UUID"
echo
echo "MCP server: Claude Code"
echo "  claude mcp add --scope user todo-fedora -- python3 $ROOT/mcp_server.py"
echo
echo "MCP server: Claude Desktop / other clients (JSON)"
cat <<EOF
  {
    "mcpServers": {
      "todo-fedora": {
        "command": "python3",
        "args": ["$ROOT/mcp_server.py"]
      }
    }
  }
EOF
