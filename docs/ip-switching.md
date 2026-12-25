# 切换出口 IP（降低同 IP 提交计数触发的风控）

脚本本身不包含任何换 IP 逻辑。这份文档记录实测有效的做法：同一出口 IP 连续提交若干份后，问卷星会返回「需要安全校验」（服务端返回码 7 / 22）并弹阿里智能验证码，**换一个出口 IP 后计数会重置**；但换 IP 不能解决提交速度过快或行为异常带来的风控（默认的 8–15 秒间隔不要调太短，实测 1 秒一份会立刻触发）。

> 换 IP 只是降低触发「安全校验」的概率，触发后仍需人工完成验证码。请自行评估对问卷星服务条款的影响。

## 方式一：换真实网络出口（不需要代理）

| 场景 | 做法 | 能否换公网 IP |
| --- | --- | --- |
| 手机热点 / 手机流量 | 手机开热点给电脑；刷几份后开关一次**飞行模式**（或关开移动数据）重新拨号，再刷新问卷页 | 通常会换成运营商分配的新 IP（CGNAT 下可能几分钟才变） |
| 家庭宽带 | 路由器 PPPoE 断开重拨 | 通常会换一个新的公网 IP |
| 校园网 | DHCP 拿到的是内网地址（如 `10.x.x.x`），出口是学校统一 NAT | **换不了**，重启网卡 / 重新拿 DHCP 只换内网地址 |

操作流程：切到新网络 → 刷新问卷标签页（脚本顶部出现提示条后继续）→ 继续自动答题。脚本不需要改任何配置。

## 方式二：Clash / Mihomo 专用分组（可自动化，推荐）

思路：不要让 `wjx.cn` 混在「国内域名直连」里，而是单独路由到一个只有几个节点 + `DIRECT` 的选择组，需要换 IP 时切组内节点即可，其他网站流量完全不受影响。

> Clash Verge Rev 的 TUN 模式会把 DNS 解析成 fake-ip，`v.wjx.cn` 仍在规则匹配阶段按域名走，所以只要加在 `GEOSITE,cn,DIRECT` 之前就有效。

### 1. 修改 Clash 配置（profile YAML）

在 `proxies:` 里放入你自己的节点（任何协议均可），然后：

```yaml
proxy-groups:
  # ... 原有分组 ...
  - name: WJX
    type: select
    proxies:
      - "节点 A"
      - "节点 B"
      - "节点 C"
      - DIRECT        # 切回直连（校园网 / 手机热点）

rules:
  # ...（保持原有规则顺序）
  - DOMAIN-SUFFIX,wjx.cn,WJX   # 必须放在 GEOSITE,cn,DIRECT 之前
  - GEOSITE,cn,DIRECT
  - GEOIP,CN,DIRECT
  - MATCH,PROXY
```

- `*.wjx.cn`（`v.wjx.cn`、`www.wjx.cn`、`image.wjx.cn` 等）都会按 `WJX` 组走；
- 原来的 `PROXY` 组和通用流量不受影响；
- 改完配置后让 Clash 重新载入配置（Clash Verge Rev 里重新启用一次当前 profile，或重启客户端）。

用 Clash Verge Rev 时，实际生效的合并配置可用它的 API 验证：

```bash
SOCK=/run/clash-verge-service/users/$(id -u)/verge-mihomo.sock
curl -s --unix-socket "$SOCK" http://localhost/rules | grep -o 'wjx[^}]*'
curl -s --unix-socket "$SOCK" http://localhost/proxies/WJX
```

### 2. 测节点通不通

Clash 的延迟测试会真正通过该节点访问目标网址：

```bash
SOCK=/run/clash-verge-service/users/$(id -u)/verge-mihomo.sock
for NODE in "节点 A" "节点 B" "节点 C"; do
  ENC=$(python3 -c 'import sys,urllib.parse; print(urllib.parse.quote(sys.argv[1], safe=""))' "$NODE")
  echo -n "$NODE -> "
  curl -s --unix-socket "$SOCK" \
    "http://localhost/proxies/$ENC/delay?timeout=6000&url=https%3A%2F%2Fwww.wjx.cn%2F"
  echo
done
```

返回 `{"delay": 439}` 就是通的；`{"message":"Timeout"}` 的节点不能用，不要放进 `WJX` 组，否则加载不出问卷。

### 3. 切换节点

**在 Clash Verge Rev 界面里**：代理页找到 `WJX` 分组，点选目标节点即可。

**或者命令行**（仓库自带 `tools/clash-wjx-node.sh`）：

```bash
export CLASH_SOCK=/run/clash-verge-service/users/$(id -u)/verge-mihomo.sock

tools/clash-wjx-node.sh list                # 查看当前节点和可选列表
tools/clash-wjx-node.sh use "节点 B"        # 切到指定节点
tools/clash-wjx-node.sh next "节点 A" "节点 B" "节点 C" "DIRECT"   # 轮换到下一个
```

如果开了 external-controller（HTTP 端口 + secret），也可以直接用 `CLASH_API=http://127.0.0.1:9097 CLASH_SECRET=xxx tools/clash-wjx-node.sh list`。

切换节点后**刷新问卷标签页**（浏览器已有连接会继续走旧节点），脚本状态保存在 cookie 里，不会丢计数。

等价的手动 curl（unix socket）：

```bash
curl -s --unix-socket "$SOCK" -X PUT http://localhost/proxies/WJX \
  -H 'Content-Type: application/json' \
  -d '{"name":"节点 B"}'
```

### 4. 建议的轮换方式

- 每触发一次「需要安全校验」→ 换下一个能通的节点 → 刷新问卷页 → 在弹窗里完成一次验证码后继续；
- 或者每 2–3 份成功就主动换一次节点（不等到弹窗）；
- 节点列表里保留 `DIRECT`，手机热点/校园网下可随时切回直连；
- 节点是别人/服务商的出口，同样可能被问卷星风控标记，换到新节点后如果第一份就弹验证，说明这个节点也被标记了，直接换下一个。

### 验证流量确实走了 WJX 组

```bash
# 刷问卷时看当前连接走的是哪条链
curl -s --unix-socket "$SOCK" http://localhost/connections \
  | python3 -c "import sys,json; [print(c['metadata'].get('host'), c.get('chains')) for c in json.load(sys.stdin).get('connections',[]) if 'wjx' in (c['metadata'].get('host') or '')]"
```

输出类似 `v.wjx.cn ['节点 A', 'WJX']` 即生效；如果是 `['DIRECT']` 说明规则顺序不对或被其他规则抢先匹配。

## 注意

- 不要把带节点密码 / 订阅地址的 Clash 配置提交到仓库；文档和脚本里只用占位名。
- 换 IP 只重置「同 IP 计数」类风控；提交太快、`ktimes` 计数异常、同一设备指纹等仍可能触发验证，脚本默认的 8–15 秒间隔 + 每份清理站点数据（`CLEAR_SITE_DATA`）是在同一 IP 下稳定通过的前提。
- 遇到验证码脚本会暂停等待人工完成，不会自动破解。
