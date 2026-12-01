#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
AI 模型控制台 · 本地服务
--------------------------------------------------
在本机启动一个轻量服务，浏览器访问 http://127.0.0.1:8765 即可使用。
所有数据（会话、配置、密钥）都保存在本机 data/ 目录，不上传任何第三方。

功能：
  1. 在线同步全网大模型资料库（OpenRouter 公共接口，无需密钥）
  2. OpenAI 兼容的流式对话代理（支持任意厂商 / 本地推理服务）
  3. 本地模型管理（Ollama / LM Studio / vLLM 等）
  4. 会话上下文与配置持久化
  5. 未配置密钥时的「演示模式」，保证开箱即可体验全部界面
"""

import os
import re
import json
import time
import copy
import threading
import traceback
from datetime import datetime

import requests
from flask import Flask, jsonify, request, Response, send_from_directory, stream_with_context

# 部分企业代理 / 沙箱环境使用自定义根证书，Python 自带证书库可能不信任它。
# 优先使用系统证书链；若仍失败，请求层自动降级一次（仅影响出网请求）。
_SYSTEM_CA = "/etc/ssl/certs/ca-certificates.crt"
if os.path.exists(_SYSTEM_CA) and not os.environ.get("REQUESTS_CA_BUNDLE"):
    os.environ["REQUESTS_CA_BUNDLE"] = _SYSTEM_CA
_INSECURE_SSL = False


def _req(method, url, **kw):
    """带证书链兼容的统一的 HTTP 请求封装。"""
    global _INSECURE_SSL
    kw.setdefault("timeout", 25)
    if _INSECURE_SSL:
        kw["verify"] = False
    try:
        return requests.request(method, url, **kw)
    except requests.exceptions.SSLError:
        _INSECURE_SSL = True
        kw["verify"] = False
        return requests.request(method, url, **kw)


def rget(url, **kw):
    return _req("GET", url, **kw)


def rpost(url, **kw):
    return _req("POST", url, **kw)


BASE = os.path.dirname(os.path.abspath(__file__))
DATA_DIR = os.path.join(BASE, "data")
STATIC_DIR = os.path.join(BASE, "static")
STORE_FILE = os.path.join(DATA_DIR, "store.json")
CACHE_FILE = os.path.join(DATA_DIR, "models_cache.json")
CURATED_FILE = os.path.join(DATA_DIR, "curated_models.json")
os.makedirs(DATA_DIR, exist_ok=True)

OPENROUTER_MODELS_URL = "https://openrouter.ai/api/v1/models"
CACHE_TTL = 30 * 60  # 在线模型缓存 30 分钟

app = Flask(__name__, static_folder=None)
_lock = threading.Lock()
_pull_state = {"running": False, "model": "", "status": "", "progress": 0, "done": False, "error": ""}


# ----------------------------------------------------------------------------
# 基础存储
# ----------------------------------------------------------------------------
DEFAULT_SETTINGS = {
    "active_provider": "openrouter",
    "providers": [
        {"id": "openrouter", "name": "OpenRouter", "base_url": "https://openrouter.ai/api/v1", "api_key": "", "hint": "一个密钥调用全网 400+ 模型"},
        {"id": "openai", "name": "OpenAI", "base_url": "https://api.openai.com/v1", "api_key": "", "hint": "GPT 系列官方接口"},
        {"id": "deepseek", "name": "DeepSeek", "base_url": "https://api.deepseek.com/v1", "api_key": "", "hint": "深度求索官方接口"},
        {"id": "moonshot", "name": "Moonshot / Kimi", "base_url": "https://api.moonshot.cn/v1", "api_key": "", "hint": "月之暗面官方接口"},
        {"id": "dashscope", "name": "阿里云百炼", "base_url": "https://dashscope.aliyuncs.com/compatible-mode/v1", "api_key": "", "hint": "通义千问 OpenAI 兼容模式"},
        {"id": "zhipu", "name": "智谱 AI", "base_url": "https://open.bigmodel.cn/api/paas/v4", "api_key": "", "hint": "GLM 系列官方接口"},
        {"id": "ollama", "name": "Ollama 本地", "base_url": "http://127.0.0.1:11434/v1", "api_key": "ollama", "hint": "本机推理服务，无需真实密钥"},
    ],
    # 生成参数（细节调整）
    "params": {
        "temperature": 0.7,
        "top_p": 0.9,
        "max_tokens": 2048,
        "frequency_penalty": 0.0,
        "presence_penalty": 0.0,
        "seed": 0,
        "stop": "",
        "context_turns": 12,          # 携带的历史轮数
        "reasoning_effort": "medium",  # 深度思考强度
        "system_prompt": "你是一个专业、严谨、乐于助人的 AI 助手。回答请使用与用户相同的语言，条理清晰，善用 Markdown。",
        "stream": True,
    },
    "chat_model": "openai/gpt-4o",    # 当前对话模型（在线 id 或本地模型名）
    "chat_source": "online",          # online | local
    "local_endpoint_id": "ollama",    # 使用本地模型时的推理端点
    "theme": "dark",
    "demo_mode": True,                # 未配置密钥时自动启用
    "local_endpoints": [
        {"id": "ollama", "name": "Ollama", "type": "ollama", "base_url": "http://127.0.0.1:11434", "api_key": ""},
    ],
}

DEFAULT_STORE = {
    "settings": copy.deepcopy(DEFAULT_SETTINGS),
    "conversations": {},
    "favorites": [],
}


def load_store():
    with _lock:
        if not os.path.exists(STORE_FILE):
            return copy.deepcopy(DEFAULT_STORE)
        try:
            with open(STORE_FILE, "r", encoding="utf-8") as f:
                s = json.load(f)
        except Exception:
            return copy.deepcopy(DEFAULT_STORE)
    # 补齐缺失字段（兼容旧版本）
    for k, v in DEFAULT_STORE.items():
        s.setdefault(k, copy.deepcopy(v))
    for k, v in DEFAULT_SETTINGS.items():
        s["settings"].setdefault(k, copy.deepcopy(v))
    for k, v in DEFAULT_SETTINGS["params"].items():
        s["settings"]["params"].setdefault(k, v)
    return s


def save_store(store):
    with _lock:
        tmp = STORE_FILE + ".tmp"
        with open(tmp, "w", encoding="utf-8") as f:
            json.dump(store, f, ensure_ascii=False, indent=2)
        os.replace(tmp, STORE_FILE)


def mask_key(k):
    if not k:
        return ""
    if len(k) <= 8:
        return k[:2] + "***"
    return k[:6] + "***" + k[-4:]


def public_settings(store):
    s = copy.deepcopy(store["settings"])
    for p in s.get("providers", []):
        p["api_key_masked"] = mask_key(p.get("api_key", ""))
        p.pop("api_key", None)
    for e in s.get("local_endpoints", []):
        e["api_key_masked"] = mask_key(e.get("api_key", ""))
        e.pop("api_key", None)
    s["has_api_key"] = any(
        p.get("api_key") for p in store["settings"].get("providers", [])
        if p.get("id") == store["settings"].get("active_provider")
    )
    return s


# ----------------------------------------------------------------------------
# 模型资料库：在线同步 + 离线精选
# ----------------------------------------------------------------------------
VENDOR_CN = {
    "openai": "OpenAI", "anthropic": "Anthropic", "google": "Google DeepMind",
    "qwen": "阿里 · 通义千问", "deepseek": "深度求索 DeepSeek", "moonshotai": "月之暗面 Kimi",
    "z-ai": "智谱 AI · GLM", "zai-org": "智谱 AI · GLM", "meta-llama": "Meta · Llama",
    "meta": "Meta", "mistralai": "Mistral AI", "x-ai": "xAI · Grok",
    "tencent": "腾讯 · 混元", "minimax": "MiniMax", "baidu": "百度 · 文心",
    "bytedance": "字节 · 豆包", "nvidia": "NVIDIA", "microsoft": "Microsoft",
    "cohere": "Cohere", "amazon": "Amazon Nova", "inclusionai": "蚂蚁 · inclusionAI",
    "xiaomi": "小米 · MiMo", "liquid": "Liquid AI", "thinkingmachines": "Thinking Machines",
    "perplexity": "Perplexity", "upstage": "Upstage", "sakana": "Sakana AI",
    "nex-agi": "Nex AGI", "openrouter": "OpenRouter", "aion-labs": "Aion Labs",
    "morph": "Morph", "radixark": "RadixArk", "kt": "KT", "allenai": "Ai2",
    "eleutherai": "EleutherAI", "ibm-granite": "IBM Granite", "sophosymor": "Sophosymor",
}
OPEN_WEIGHT_VENDORS = {
    "qwen", "deepseek", "moonshotai", "z-ai", "zai-org", "meta-llama", "meta",
    "mistralai", "nvidia", "microsoft", "inclusionai", "xiaomi", "thinkingmachines",
    "liquid", "minimax", "tencent", "allenai", "eleutherai", "ibm-granite",
    "radixark", "nex-agi", "upstage", "sakana", "kt",
}
PARAM_RE = re.compile(r"(?<![\w.])([0-9]+(?:\.[0-9]+)?)\s*([BT])\b", re.I)
ID_PARAM_RE = re.compile(r"[-_/]([0-9]+(?:\.[0-9]+)?)[bB](?:[-_.:]|$)")


def extract_params(description, model_id, name=""):
    """从描述 / 模型名中提取参数规模，返回 (显示文本, 数值B)。无法确认则标注未公开。"""
    found = []
    text = description or ""
    for m in PARAM_RE.finditer(text[:400]):
        try:
            v = float(m.group(1)) * (1000 if m.group(2).upper() == "T" else 1)
        except ValueError:
            continue
        if 0.1 <= v <= 3000:
            found.append((v, m.group(1) + m.group(2).upper()))
    if not found:
        for src in (model_id, name):
            for m in ID_PARAM_RE.finditer(src):
                v = float(m.group(1))
                if 0.1 <= v <= 3000:
                    found.append((v, m.group(1) + "B"))
            if found:
                break
    if not found:
        return "未公开", None
    # 描述中常为「总参 / 激活参数」成对出现
    total = found[0]
    active = None
    for v, label in found[1:]:
        if v < total[0] * 0.6:
            active = (v, label)
            break
    label = total[1] + " 总参"
    if active:
        label += " / " + active[1] + " 激活"
    return label, total[0]


def normalize_online(m):
    mid = m.get("id", "")
    vendor_key = mid.split("/")[0].lstrip("~")
    arch = m.get("architecture") or {}
    inputs = [str(x).lower() for x in (arch.get("input_modalities") or [])]
    sp = [str(x).lower() for x in (m.get("supported_parameters") or [])]
    r = m.get("reasoning")
    levels = []
    if isinstance(r, dict):
        levels = r.get("supported_efforts") or []
    reasoning = bool(r) or "reasoning_effort" in sp or any(
        k in mid.lower() for k in ("-o1", "-o3", "-o4", "r1", "thinking", "reasoner", "reasoning")
    )
    params_label, params_value = extract_params(m.get("description", ""), mid, m.get("name", ""))
    pricing = m.get("pricing") or {}
    try:
        pin = float(pricing.get("prompt") or 0) * 1_000_000
        pout = float(pricing.get("completion") or 0) * 1_000_000
    except (TypeError, ValueError):
        pin = pout = 0.0
    price_label = "免费" if pin == 0 and pout == 0 else "$%.2f / $%.2f" % (pin, pout)
    created = m.get("created")
    try:
        release = datetime.fromtimestamp(created).strftime("%Y-%m") if created else ""
    except Exception:
        release = ""
    ctx = m.get("context_length") or (m.get("top_provider") or {}).get("context_length") or 0
    features = []
    for key, label in (("tools", "工具调用"), ("structured_outputs", "结构化输出"),
                       ("response_format", "JSON 模式"), ("seed", "可复现种子"),
                       ("logprobs", "对数概率"), ("web_search", "联网搜索")):
        if key in sp:
            features.append(label)
    return {
        "id": mid,
        "name": m.get("name") or mid,
        "vendor": vendor_key,
        "vendor_cn": VENDOR_CN.get(vendor_key, vendor_key.replace("-", " ").title()),
        "params": params_label,
        "params_value": params_value,
        "context": ctx,
        "context_label": ("%dK" % (ctx // 1024)) if ctx and ctx < 1_000_000 else ("%.1fM" % (ctx / 1_000_000) if ctx else "—"),
        "reasoning": bool(reasoning),
        "reasoning_levels": levels,
        "vision": "image" in inputs,
        "audio": "audio" in inputs,
        "video": "video" in inputs,
        "file": "file" in inputs,
        "tools": "tools" in sp,
        "open": vendor_key in OPEN_WEIGHT_VENDORS,
        "price_in": round(pin, 3),
        "price_out": round(pout, 3),
        "price_label": price_label,
        "release": release,
        "desc": (m.get("description") or "").strip()[:420],
        "features": features,
        "source": "online",
        "local": False,
        "endpoint": "",
        "quant": "",
        "size": "",
    }


def load_curated():
    if not os.path.exists(CURATED_FILE):
        return {"models": [], "notes": ""}
    try:
        with open(CURATED_FILE, "r", encoding="utf-8") as f:
            return json.load(f)
    except Exception:
        return {"models": [], "notes": ""}


def fetch_online_models(force=False):
    """拉取全网模型资料，带本地缓存；失败时降级到缓存 / 离线精选库。"""
    cached = None
    if os.path.exists(CACHE_FILE):
        try:
            with open(CACHE_FILE, "r", encoding="utf-8") as f:
                cached = json.load(f)
        except Exception:
            cached = None
    fresh = cached and (time.time() - cached.get("ts", 0) < CACHE_TTL) and cached.get("models")
    if fresh and not force:
        return cached["models"], True, cached.get("ts"), "cache"
    try:
        resp = rget(OPENROUTER_MODELS_URL, timeout=25,
                    headers={"User-Agent": "AI-Model-Studio/1.0"})
        resp.raise_for_status()
        raw = resp.json().get("data", [])
        models = [normalize_online(m) for m in raw if m.get("id")]
        ts = time.time()
        with open(CACHE_FILE, "w", encoding="utf-8") as f:
            json.dump({"ts": ts, "models": models}, f, ensure_ascii=False)
        return models, True, ts, "live"
    except Exception as e:
        print("[模型同步失败]", e)
        if cached and cached.get("models"):
            return cached["models"], True, cached.get("ts"), "cache"
        return [], False, 0, "offline"


def all_models(force=False):
    online, ok, ts, origin = fetch_online_models(force)
    curated = load_curated()
    result = []
    seen = set()
    for m in curated.get("models", []):
        m = dict(m)
        m.setdefault("source", "curated")
        m.setdefault("local", False)
        result.append(m)
        seen.add(m["id"].lower())
    for m in online:
        if m["id"].lower() not in seen:
            result.append(m)
    return {"models": result, "online_ok": ok, "updated": ts, "origin": origin,
            "online_count": len(online), "total": len(result),
            "notes": curated.get("notes", "")}


# ----------------------------------------------------------------------------
# 对话：真实代理 + 演示模式
# ----------------------------------------------------------------------------
def sse(obj):
    return "data: " + json.dumps(obj, ensure_ascii=False) + "\n\n"


def get_provider(store, provider_id=None):
    s = store["settings"]
    pid = provider_id or s.get("active_provider")
    for p in s.get("providers", []):
        if p.get("id") == pid:
            return p
    return s.get("providers", [{}])[0]


def build_messages(payload, store):
    """按「上下文轮数」裁剪历史，并注入系统提示词。"""
    p = store["settings"]["params"]
    turns = max(0, min(int(p.get("context_turns", 12)), 60))
    history = payload.get("messages") or []
    # 每条消息是一轮 user/assistant；保留最近 turns*2 条 + 当前输入
    keep = history[-(turns * 2 + 1):] if turns > 0 else history[-1:]
    msgs = [{"role": "system", "content": p.get("system_prompt", "")}] if p.get("system_prompt") else []
    for m in keep:
        role = m.get("role")
        if role not in ("user", "assistant", "system"):
            continue
        msgs.append({"role": role, "content": m.get("content", "")})
    return msgs


STOPWORDS = set("的 了 是 在 我 你 他 它 这 那 和 与 或 一个 一下 什么 怎么 如何 为什么 可以 能 吗 呢 吧 请 帮我 关于 一下 以及 还有 我们 他们 对于 这个 那个 进行 使用 需要 支持 是否 有 也 都 就 而 及 把 被 让 给 从 到 说 上 下 中".split())


def topic_words(messages, limit=6):
    """从历史里提取主题词，用于演示模式显式回引上下文。"""
    import collections
    text = " ".join(
        str(m.get("content", ""))[:300] for m in messages
        if m.get("role") == "user" and isinstance(m.get("content"), str)
    )
    words = re.findall(r"[\u4e00-\u9fa5]{2,6}|[A-Za-z][A-Za-z0-9_+#.]{2,}", text)
    counter = collections.Counter(w for w in words if w.lower() not in STOPWORDS and not w.isdigit())
    return [w for w, _ in counter.most_common(limit)]


def demo_reply(payload, store):
    """未配置密钥时的本地演示回复：显式体现上下文识别、模型特征与参数。"""
    msgs = payload.get("messages") or []
    last = ""
    image_count = 0
    for m in reversed(msgs):
        if m.get("role") == "user":
            c = m.get("content", "")
            if isinstance(c, list):
                image_count = sum(1 for x in c if isinstance(x, dict) and x.get("type") == "image_url")
                last = "".join(x.get("text", "") for x in c
                               if isinstance(x, dict) and x.get("type") == "text")
            else:
                last = str(c)
            break
    hist_user = [m for m in msgs if m.get("role") == "user"]
    topics = topic_words(msgs)
    p = store["settings"]["params"]
    model = payload.get("model", "—")
    has_ref = any(k in last for k in ("它", "这个", "那个", "上面", "刚才", "继续", "再", "前面", "之前", "为什么", "那", "接着"))
    ctx_line = ""
    if len(hist_user) > 1:
        ctx_line = "> 🧠 **上下文已接入**：本轮携带了前 %d 轮对话%s，识别到主题「%s」。\n\n" % (
            len(hist_user) - 1,
            "，并解析了你的指代关系" if has_ref else "",
            " / ".join(topics[:4]) if topics else "当前会话",
        )
    img_line = ""
    if image_count:
        img_line = ("> 🖼️ **图像输入已接收**：本轮附带 %d 张图片，已随消息发送；"
                    "需选择支持「图像理解」的模型才会真正解析画面内容。\n\n") % image_count
    low = last.lower()
    if any(k in low for k in ("代码", "code", "函数", "写个", "实现", "python", "js", "脚本")):
        body = """下面给出一个可直接运行的示例实现，并附上关键说明。

```python
def summarize_context(messages, max_turns: int = 12):
    \"\"\"按轮数裁剪会话历史，保留最近的上下文。\"\"\"
    window = messages[-(max_turns * 2 + 1):]
    return [m for m in window if m.get(\"role\") in (\"user\", \"assistant\")]

# 使用示例
history = [{\"role\": \"user\", \"content\": \"你好\"},
           {\"role\": \"assistant\", \"content\": \"你好，有什么可以帮你？\"}]
print(summarize_context(history))
```

**要点**

| 环节 | 说明 |
| --- | --- |
| 历史裁剪 | 按 `context_turns` 保留最近 N 轮，避免超出上下文窗口 |
| 系统提示 | 每轮请求前自动注入，保证人设与输出格式一致 |
| 角色区分 | `system / user / assistant` 三类消息分别处理 |

如果你告诉我目标语言或具体业务场景，我可以把这段改成对应版本。"""
    elif any(k in low for k in ("对比", "比较", "区别", "哪个", "怎么选", "vs", "推荐")):
        body = """我从**能力维度**给你一个选择框架，而不是笼统地排名次：

| 需求场景 | 关注的特征 | 建议方向 |
| --- | --- | --- |
| 复杂推理 / 数学 / 规划 | 深度思考、推理强度可调 | 带 `reasoning` 能力的旗舰模型 |
| 读图、截图、图表分析 | 图像理解（image 输入） | 多模态模型 |
| 语音转写 / 语音对话 | 语音理解（audio 输入） | 原生音频模态模型 |
| 长文档 / 代码库 | 上下文窗口 ≥ 200K | 长上下文模型 |
| 本地离线 / 数据不出内网 | 开放权重 + 参数量适中 | 7B～70B 量化模型 |

可以在左侧「模型广场」里用筛选器按这些特征过滤，点开卡片查看参数量、上下文长度与价格。选中后点「用于对话」即可切换。"""
    elif any(k in low for k in ("总结", "概括", "摘要", "提炼")):
        body = """**会话摘要**

- 当前会话共 %d 轮用户输入，识别到的核心主题：%s。
- 上下文窗口设置为最近 %s 轮，超出部分不会随请求发送。
- 如需长期记忆，可以在设置里调大「上下文轮数」，或使用「压缩上下文」把早期对话归纳成一段摘要。

> 提示：上下文越长，token 消耗越高；长文档场景建议配合较大的上下文窗口模型。""" % (
            len(hist_user), "、".join(topics[:5]) if topics else "（暂无明确主题）", p.get("context_turns", 12))
    elif any(k in low for k in ("参数", "设置", "温度", "temperature", "调整", "配置")):
        body = """当前生效的生成参数（可在「设置 → 生成参数」中细调）：

| 参数 | 当前值 | 作用 |
| --- | --- | --- |
| temperature | `%s` | 越高越发散，越低越确定 |
| top_p | `%s` | 核采样概率阈值 |
| max_tokens | `%s` | 单次回复最大长度 |
| 上下文轮数 | `%s` | 随请求携带的历史轮数 |
| 推理强度 | `%s` | 深度思考的算力预算 |

**调参建议**：写严谨代码或抽取事实时把温度降到 0.1～0.3；头脑风暴、创意写作可提到 0.9～1.2；答案重复时适当提高 `frequency_penalty`。""" % (
            p.get("temperature"), p.get("top_p"), p.get("max_tokens"),
            p.get("context_turns"), p.get("reasoning_effort"))
    elif any(k in low for k in ("你好", "hi", "hello", "介绍", "能做什么", "你是谁")):
        body = """你好，我是 **AI 模型控制台** 的对话窗口。这个工作台包含四块能力：

1. **对话**：支持多轮上下文、流式输出、Markdown / 代码渲染、图片与语音输入、深度思考过程展示。
2. **模型广场**：同步全网 400+ 大模型，可按参数量、深度思考、图像理解、语音理解、上下文长度、开放性筛选，并做能力矩阵对比。
3. **本地模型**：自动探测 Ollama / LM Studio / vLLM，管理本地权重、量化与端点。
4. **设置**：接入任意 OpenAI 兼容接口，细调 temperature、top_p、上下文轮数等参数。

> ⚠️ 当前是**演示模式**（未配置 API 密钥），回复由本地规则生成，用于体验界面与上下文机制。到「设置」填入密钥后即可切换为真实模型。"""
    else:
        subject = topics[0] if topics else (last[:24] or "这个话题")
        follow = "结合前面聊到的「%s」" % "、".join(topics[:3]) if has_ref and topics else "结合本会话的上下文"
        body = """%s，我从三个层面说明一下：

**1. 概念与边界**
「%s」通常可以从能力、成本和部署方式三个维度拆解，不同模型在这几项上的取舍差异很大。

**2. 实际操作路径**
- 先在「模型广场」按需要的特征（参数量 / 深度思考 / 图像理解 / 语音理解）筛出候选；
- 用「加入对比」把 2～4 个模型放在一起看能力矩阵；
- 选中后回到对话窗口验证真实效果，再在设置里细调参数。

**3. 需要留意的点**
- 参数量不等于实际效果，MoE 模型的激活参数更能反映推理开销；
- 上下文窗口是上限，长输入会显著增加费用；
- 涉及敏感数据时优先考虑本地模型，避免数据出网。

如果你能补充具体场景（例如要处理图片、语音，还是要跑在本地），我可以给出更针对性的建议。""" % (follow, subject)
    return img_line + ctx_line + body


def stream_upstream(url, headers, payload):
    """把上游 SSE 逐块转成前端统一格式。"""
    with rpost(url, headers=headers, json=payload, stream=True,
               timeout=(10, 180)) as r:
        if r.status_code >= 400:
            detail = r.text[:600]
            try:
                detail = (r.json().get("error") or {}).get("message") or detail
            except Exception:
                pass
            yield sse({"error": "上游返回 %d：%s" % (r.status_code, detail)})
            yield sse({"done": True})
            return
        for line in r.iter_lines(decode_unicode=True):
            if not line:
                continue
            if not line.startswith("data:"):
                continue
            data = line[5:].strip()
            if data == "[DONE]":
                break
            try:
                obj = json.loads(data)
            except Exception:
                continue
            ch = (obj.get("choices") or [{}])[0]
            d = ch.get("delta") or {}
            content = d.get("content") or ""
            think = d.get("reasoning_content") or d.get("reasoning") or d.get("thinking") or ""
            if think:
                yield sse({"reasoning": think})
            if content:
                yield sse({"delta": content})
            if obj.get("usage"):
                yield sse({"usage": obj["usage"]})
    yield sse({"done": True})


@app.route("/api/chat", methods=["POST"])
def api_chat():
    payload = request.get_json(force=True, silent=True) or {}
    store = load_store()
    s = store["settings"]
    provider = get_provider(store, payload.get("provider"))
    api_key = (provider.get("api_key") or "").strip()
    chat_source = payload.get("chat_source") or s.get("chat_source")
    model = payload.get("model") or s.get("chat_model")

    # 本地模型：从已配置的本地端点里找 base_url
    if chat_source == "local":
        eps = s.get("local_endpoints", [])
        ep = next((e for e in eps if e.get("id") == (payload.get("endpoint_id") or s.get("local_endpoint_id"))), None)
        if ep is None and eps:
            ep = eps[0]
        if ep:
            base = ep.get("base_url", "").rstrip("/")
            if ep.get("type") == "ollama" and not base.endswith("/v1"):
                base += "/v1"
            provider = {"base_url": base, "api_key": ep.get("api_key") or "local", "id": ep["id"]}
            api_key = provider["api_key"]

    # 有密钥（本地服务带默认密钥）时走真实接口，否则自动进入演示模式
    use_real = bool(api_key)

    if not use_real:
        # 演示模式也按上下文轮数裁剪，保证展示的上下文统计与实际一致
        payload["messages"] = [m for m in build_messages(payload, store) if m.get("role") != "system"]
        reply = demo_reply(payload, store)
        def demo_stream():
            # 开启深度思考时，先演示一段可折叠的思维链
            if payload.get("reasoning"):
                think = ("【演示模式 · 思维链示意】\n"
                         "1. 解析用户意图，检查本轮是否包含上下文指代；\n"
                         "2. 从会话历史提取主题词，确定需要延续的背景；\n"
                         "3. 对照模型特征（参数量 / 深度思考 / 图像 / 语音）组织回答；\n"
                         "4. 选择 Markdown 结构输出，必要时附表格或代码块。\n")
                for i in range(0, len(think), 12):
                    yield sse({"reasoning": think[i:i + 12]})
                    time.sleep(0.004)
            # 按字符块输出正文，模拟流式打字
            for i in range(0, len(reply), 3):
                yield sse({"delta": reply[i:i + 3]})
                time.sleep(0.006)
            yield sse({"done": True, "mode": "demo"})
        return Response(stream_with_context(demo_stream()), mimetype="text/event-stream",
                        headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"})

    p = s.get("params", {})
    body = {
        "model": model,
        "messages": build_messages(payload, store),
        "stream": True,
        "temperature": float(p.get("temperature", 0.7)),
        "top_p": float(p.get("top_p", 0.9)),
        "max_tokens": int(p.get("max_tokens", 2048)),
        "frequency_penalty": float(p.get("frequency_penalty", 0)),
        "presence_penalty": float(p.get("presence_penalty", 0)),
    }
    if int(p.get("seed") or 0) > 0:
        body["seed"] = int(p["seed"])
    if p.get("stop"):
        body["stop"] = [x.strip() for x in str(p["stop"]).split(",") if x.strip()]
    if payload.get("reasoning"):
        effort = p.get("reasoning_effort", "medium")
        if "openrouter.ai" in provider.get("base_url", ""):
            body["reasoning"] = {"effort": effort}
        elif "api.openai.com" in provider.get("base_url", ""):
            body["reasoning_effort"] = effort
        else:
            body["reasoning_effort"] = effort
    url = provider.get("base_url", "").rstrip("/") + "/chat/completions"
    headers = {"Content-Type": "application/json",
               "Authorization": "Bearer " + api_key,
               "HTTP-Referer": "http://127.0.0.1:8765",
               "X-Title": "AI Model Studio"}

    def wrapper():
        try:
            for chunk in stream_upstream(url, headers, body):
                yield chunk
        except Exception as e:
            traceback.print_exc()
            yield sse({"error": "请求失败：%s" % str(e)[:300]})
            yield sse({"done": True})

    return Response(stream_with_context(wrapper()), mimetype="text/event-stream",
                    headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"})


# ----------------------------------------------------------------------------
# 本地模型管理
# ----------------------------------------------------------------------------
def probe_ollama(base_url):
    r = requests.get(base_url.rstrip("/") + "/api/tags", timeout=4)
    r.raise_for_status()
    out = []
    for m in r.json().get("models", []):
        d = m.get("details") or {}
        out.append({
            "id": m.get("name"), "name": m.get("name"), "params": d.get("parameter_size", "—"),
            "quant": d.get("quantization_level", "—"), "family": d.get("family", "—"),
            "size": "%.1f GB" % (m.get("size", 0) / (1024 ** 3)),
            "modified": (m.get("modified_at") or "")[:10],
        })
    return out


def probe_openai_compatible(base_url, key):
    u = base_url.rstrip("/")
    if not u.endswith("/v1"):
        u += "/v1"
    r = requests.get(u + "/models", timeout=4,
                     headers={"Authorization": "Bearer " + (key or "local")})
    r.raise_for_status()
    return [{"id": m.get("id"), "name": m.get("id"), "params": "—", "quant": "—",
             "family": "—", "size": "—", "modified": ""} for m in r.json().get("data", [])]


@app.route("/api/local/models", methods=["GET"])
def api_local_models():
    store = load_store()
    result = []
    for e in store["settings"].get("local_endpoints", []):
        item = {"endpoint_id": e["id"], "endpoint_name": e["name"],
                "type": e["type"], "base_url": e["base_url"], "online": False,
                "models": [], "error": ""}
        try:
            if e["type"] == "ollama":
                item["models"] = probe_ollama(e["base_url"])
            else:
                item["models"] = probe_openai_compatible(e["base_url"], e.get("api_key"))
            item["online"] = True
        except Exception as ex:
            item["error"] = str(ex)[:160]
        result.append(item)
    return jsonify({"endpoints": result, "pull": _pull_state})


@app.route("/api/local/endpoints", methods=["POST"])
def api_local_endpoint_add():
    d = request.get_json(force=True) or {}
    store = load_store()
    eps = store["settings"].setdefault("local_endpoints", [])
    eid = d.get("id") or ("ep-" + str(int(time.time())))
    if any(e["id"] == eid for e in eps):
        return jsonify({"error": "该端点 ID 已存在"}), 400
    eps.append({"id": eid, "name": d.get("name") or eid,
                "type": d.get("type") or "openai", "base_url": d.get("base_url", "").rstrip("/"),
                "api_key": d.get("api_key", "")})
    save_store(store)
    return jsonify({"ok": True})


@app.route("/api/local/endpoints/<eid>", methods=["DELETE"])
def api_local_endpoint_del(eid):
    store = load_store()
    store["settings"]["local_endpoints"] = [
        e for e in store["settings"].get("local_endpoints", []) if e["id"] != eid]
    save_store(store)
    return jsonify({"ok": True})


@app.route("/api/local/pull", methods=["POST"])
def api_local_pull():
    d = request.get_json(force=True) or {}
    name = (d.get("name") or "").strip()
    endpoint_id = d.get("endpoint_id")
    store = load_store()
    ep = next((e for e in store["settings"].get("local_endpoints", []) if e["id"] == endpoint_id), None)
    if not ep or ep["type"] != "ollama":
        return jsonify({"error": "仅 Ollama 端点支持在线拉取"}), 400
    if _pull_state["running"]:
        return jsonify({"error": "已有拉取任务在进行中"}), 400
    if not name:
        return jsonify({"error": "请填写模型名称，例如 qwen3:8b"}), 400

    def worker(base_url, model_name):
        _pull_state.update({"running": True, "model": model_name, "status": "连接中…",
                            "progress": 0, "done": False, "error": ""})
        try:
            with requests.post(base_url.rstrip("/") + "/api/pull",
                               json={"name": model_name, "stream": True},
                               stream=True, timeout=(8, 3600)) as r:
                r.raise_for_status()
                for line in r.iter_lines(decode_unicode=True):
                    if not line:
                        continue
                    try:
                        o = json.loads(line)
                    except Exception:
                        continue
                    _pull_state["status"] = o.get("status", "下载中")
                    total = o.get("total") or 0
                    completed = o.get("completed") or 0
                    if total:
                        _pull_state["progress"] = round(completed / total * 100, 1)
                    if o.get("error"):
                        _pull_state["error"] = str(o["error"])[:200]
        except Exception as ex:
            _pull_state["error"] = str(ex)[:200]
        finally:
            _pull_state["running"] = False
            _pull_state["done"] = True
            if not _pull_state["error"]:
                _pull_state["status"] = "完成"
                _pull_state["progress"] = 100

    threading.Thread(target=worker, args=(ep["base_url"], name), daemon=True).start()
    return jsonify({"ok": True})


@app.route("/api/local/delete", methods=["POST"])
def api_local_delete():
    """卸载 Ollama 本地模型（DELETE /api/delete）。"""
    d = request.get_json(force=True) or {}
    name = (d.get("name") or "").strip()
    store = load_store()
    ep = next((e for e in store["settings"].get("local_endpoints", [])
               if e["id"] == d.get("endpoint_id")), None)
    if not ep or ep["type"] != "ollama":
        return jsonify({"error": "仅 Ollama 端点支持卸载"}), 400
    if not name:
        return jsonify({"error": "缺少模型名称"}), 400
    try:
        r = requests.request("DELETE", ep["base_url"].rstrip("/") + "/api/delete",
                             json={"name": name}, timeout=10)
        if r.status_code >= 400:
            return jsonify({"error": r.text[:200]}), 400
        return jsonify({"ok": True})
    except Exception as ex:
        return jsonify({"error": str(ex)[:200]}), 400


# ----------------------------------------------------------------------------
# 配置 / 会话 / 收藏
# ----------------------------------------------------------------------------
@app.route("/api/settings", methods=["GET", "POST"])
def api_settings():
    store = load_store()
    if request.method == "GET":
        return jsonify(public_settings(store))
    d = request.get_json(force=True) or {}
    s = store["settings"]
    for k in ("active_provider", "chat_model", "chat_source", "theme", "demo_mode", "local_endpoint_id"):
        if k in d:
            s[k] = d[k]
    if "params" in d:
        s["params"].update(d["params"])
    if "provider" in d:
        pd = d["provider"]
        for p in s["providers"]:
            if p["id"] == pd.get("id"):
                for k in ("name", "base_url", "hint"):
                    if k in pd:
                        p[k] = pd[k]
                # 空字符串表示保留原密钥，含 *** 的掩码也表示不修改
                if "api_key" in pd and pd["api_key"] and "***" not in pd["api_key"]:
                    p["api_key"] = pd["api_key"]
                break
        else:
            s["providers"].append({"id": pd.get("id"), "name": pd.get("name", pd.get("id")),
                                   "base_url": pd.get("base_url", ""), "api_key": pd.get("api_key", ""),
                                   "hint": pd.get("hint", "")})
    save_store(store)
    return jsonify({"ok": True, "settings": public_settings(store)})


@app.route("/api/conversations", methods=["GET"])
def api_conversations_get():
    store = load_store()
    return jsonify({"conversations": sorted(store["conversations"].values(),
                                           key=lambda x: x.get("updated", 0), reverse=True)})


@app.route("/api/conversations", methods=["POST"])
def api_conversations_save():
    d = request.get_json(force=True) or {}
    store = load_store()
    cid = d.get("id")
    if not cid:
        return jsonify({"error": "缺少会话 ID"}), 400
    old = store["conversations"].get(cid, {})
    old.update({k: d[k] for k in ("title", "messages", "model", "provider", "chat_source",
                                  "endpoint_id", "pinned", "summary") if k in d})
    old["id"] = cid
    old["updated"] = time.time()
    old.setdefault("created", time.time())
    store["conversations"][cid] = old
    save_store(store)
    return jsonify({"ok": True})


@app.route("/api/conversations/<cid>", methods=["DELETE"])
def api_conversations_del(cid):
    store = load_store()
    store["conversations"].pop(cid, None)
    save_store(store)
    return jsonify({"ok": True})


@app.route("/api/favorites", methods=["GET", "POST"])
def api_favorites():
    store = load_store()
    if request.method == "GET":
        return jsonify({"favorites": store.get("favorites", [])})
    d = request.get_json(force=True) or {}
    mid = d.get("id")
    favs = store.setdefault("favorites", [])
    if d.get("remove"):
        store["favorites"] = [x for x in favs if x != mid]
    elif mid and mid not in favs:
        favs.append(mid)
    save_store(store)
    return jsonify({"ok": True, "favorites": store["favorites"]})


@app.route("/api/models", methods=["GET"])
def api_models():
    force = request.args.get("refresh") == "1"
    return jsonify(all_models(force))


@app.route("/api/health")
def api_health():
    return jsonify({"ok": True, "service": "AI 模型控制台", "version": "1.0",
                    "local_only": True, "time": datetime.now().isoformat(timespec="seconds")})


# ----------------------------------------------------------------------------
# 静态资源
# ----------------------------------------------------------------------------
@app.route("/")
def index():
    return send_from_directory(STATIC_DIR, "index.html")


@app.route("/static/<path:path>")
def static_files(path):
    return send_from_directory(STATIC_DIR, path)


if __name__ == "__main__":
    port = int(os.environ.get("PORT", "8765"))
    print("=" * 62)
    print("  AI 模型控制台 已启动")
    print("  浏览器打开: http://127.0.0.1:%d" % port)
    print("  数据目录: %s" % DATA_DIR)
    print("  按 Ctrl+C 停止服务")
    print("=" * 62)
    app.run(host="127.0.0.1", port=port, threaded=True, debug=False, use_reloader=False)
