#!/usr/bin/env bash
# 切换 Clash / Mihomo 里 WJX 分组（见 docs/ip-switching.md）的当前节点。
#
# 用法:
#   clash-wjx-node.sh list
#   clash-wjx-node.sh use    "节点名"
#   clash-wjx-node.sh next   "节点A" "节点B" "DIRECT"    # 轮换到下一个（当前不在列表里时切到第一个）
#
# 环境变量:
#   CLASH_SOCK    unix socket，例如 /run/clash-verge-service/users/$(id -u)/verge-mihomo.sock
#                 设置后走 unix socket（Clash Verge Rev 默认），此时 CLASH_API 可省略
#   CLASH_API     没设 CLASH_SOCK 时的 HTTP 地址，默认 http://127.0.0.1:9097
#   CLASH_SECRET  external-controller 的 secret（可选）
#   WJX_GROUP     分组名，默认 WJX
set -euo pipefail

GROUP="${WJX_GROUP:-WJX}"
SOCK="${CLASH_SOCK:-}"
API="${CLASH_API:-http://127.0.0.1:9097}"

api() {
    local method="$1" path="$2" data="${3:-}"
    local -a args=(-s -X "$method")
    [ -n "$SOCK" ] && args+=(--unix-socket "$SOCK" "http://localhost${path}") || args+=("${API}${path}")
    [ -n "${CLASH_SECRET:-}" ] && args+=(-H "Authorization: Bearer ${CLASH_SECRET}")
    [ -n "$data" ] && args+=(-H 'Content-Type: application/json' --data-binary "$data")
    curl "${args[@]}"
}

json_name() {
    python3 -c 'import json,sys; print(json.dumps({"name": sys.argv[1]}))' "$1"
}

cmd="${1:-list}"
case "$cmd" in
    list)
        api GET "/proxies/${GROUP}" | python3 -c '
import json, sys
d = json.load(sys.stdin)
if "all" not in d:
    print("读取失败:", d); sys.exit(1)
print("当前:", d.get("now"))
for n in d["all"]:
    print(" -", n)
'
        ;;
    use)
        [ $# -ge 2 ] || { echo "用法: $0 use \"节点名\"" >&2; exit 1; }
        api PUT "/proxies/${GROUP}" "$(json_name "$2")" >/dev/null
        echo "WJX -> $2"
        ;;
    next)
        shift
        [ $# -ge 1 ] || { echo "用法: $0 next \"节点A\" \"节点B\" ..." >&2; exit 1; }
        nodes=("$@")
        cur=$(api GET "/proxies/${GROUP}" | python3 -c 'import json,sys; print(json.load(sys.stdin).get("now",""))')
        idx=-1
        for i in "${!nodes[@]}"; do
            [ "${nodes[$i]}" = "$cur" ] && idx=$i
        done
        nxt="${nodes[$(( (idx + 1) % ${#nodes[@]} ))]}"
        api PUT "/proxies/${GROUP}" "$(json_name "$nxt")" >/dev/null
        echo "WJX: $cur -> $nxt"
        ;;
    *)
        echo "用法: $0 list | use \"节点名\" | next \"节点A\" \"节点B\" ..." >&2
        exit 1
        ;;
esac
