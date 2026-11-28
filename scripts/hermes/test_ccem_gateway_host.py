#!/usr/bin/env python3
"""Isolated host pairing regression against an explicitly supplied patched Hermes tree.

Run with the runtime Python: python -I test_ccem_gateway_host.py --source PATH.
Only synthetic callbacks and temporary native pairing stores are used; no connection
is created and import-time profile writes are confined to a temporary home.
"""
import argparse
import asyncio
import importlib.util
import json
import os
from pathlib import Path
import socket
import sys
import tempfile
import time
import types
import unittest
from unittest.mock import patch


class NativePairingProvenance(unittest.IsolatedAsyncioTestCase):
    async def test_wecom_repairing_reuses_native_request_then_existing_approval(self):
        from gateway.config import PlatformConfig
        from gateway.pairing import PairingStore
        from plugins.platforms.wecom.adapter import WeComAdapter

        with tempfile.TemporaryDirectory() as directory, patch("gateway.pairing.PAIRING_DIR", Path(directory)):
            store = PairingStore()
            host = host_module.Host({"protocolVersion": 1, "token": "x" * 48,
                "accountRef": "a" * 48, "endpoint": "http://127.0.0.1:1/rpc", "platform": "wecom"}, Path(directory))
            adapter = WeComAdapter(PlatformConfig(enabled=True))
            adapter._is_dm_intake_allowed = lambda sender: True
            adapter._text_batch_delay_seconds = adapter._attachment_text_merge_delay_seconds = 0
            host.runner = types.SimpleNamespace(_pairing_store_for=lambda source: store,
                _primary_profile_name="default", adapters={"wecom": types.SimpleNamespace(is_connected=True)})
            host.state, host.transport_ready = "running", True
            published, decisions = [], []
            host.publish = lambda: published.append(host.snapshot())
            host.rpc = lambda *args: self.fail("Pairing observation must not authorize a task")
            async def receive(event):
                decisions.append(host.pairing_hook(event=event))
            adapter.handle_message = receive
            async def packet(code, message_id, user="native-user"):
                await adapter._on_message({"headers": {"req_id": "native-request"}, "body": {
                    "msgtype": "text", "text": {"content": "/ccem connect " + code}, "msgid": message_id,
                    "from": {"userid": user}, "chatid": "native-chat", "chattype": "single"}})

            first = (await host.request("openPairing", {}))["code"]
            await packet(first, "first-message")
            self.assertEqual(decisions[-1]["reason"], "awaiting_desktop_approval")
            stale_id = next(iter(host.pending))
            native_pending = store.list_pending("wecom")
            self.assertEqual(len(native_pending), 1)
            self.assertFalse(store.is_approved("wecom", "native-user"))
            self.assertIsNone(store.generate_code("wecom", "native-user"), "real native limiter is active")

            second = (await host.request("openPairing", {}))["code"]
            await packet(first, "stale-nonce")
            self.assertEqual(decisions[-1]["reason"], "pairing_window_not_open")
            with patch.object(store, "generate_code", side_effect=AssertionError("Must reuse the native request")):
                await packet(second, "second-message")
            self.assertEqual(decisions[-1]["reason"], "awaiting_desktop_approval")
            self.assertEqual(store.list_pending("wecom"), native_pending)
            new_id = next(iter(host.pending))
            self.assertNotEqual(new_id, stale_id)
            with self.assertRaisesRegex(ValueError, "pairing_expired"):
                await host.request("approvePairing", {"id": stale_id})
            public = host.snapshot()["pending"][0]
            self.assertFalse(any(key.startswith("native") for key in public))
            self.assertFalse(store.is_approved("wecom", "native-user"), "resending never approves")
            approved = await host.request("approvePairing", {"id": new_id})
            self.assertEqual(approved["source"]["userId"], "native-user")
            self.assertTrue(store.is_approved("wecom", "native-user"))

            third = (await host.request("openPairing", {}))["code"]
            with patch.object(store, "generate_code", side_effect=AssertionError("Approved users need no new grant")):
                await packet(third, "third-message")
            self.assertEqual(decisions[-1]["reason"], "awaiting_desktop_approval")
            self.assertEqual(store.list_pending("wecom"), [])
            self.assertEqual((await host.request("approvePairing", {"id": next(iter(host.pending))}))["source"], approved["source"])

            fourth = (await host.request("openPairing", {}))["code"]
            await packet(fourth, "revoked-before-approval")
            store.revoke("wecom", "native-user")
            with self.assertRaisesRegex(ValueError, "pairing_approval_failed"):
                await host.request("approvePairing", {"id": next(iter(host.pending))})
            self.assertFalse(store.is_approved("wecom", "native-user"))

            retry = (await host.request("openPairing", {}))["code"]
            await packet(retry, "rate-limited-no-native-request")
            self.assertEqual(decisions[-1]["reason"], "pairing_rate_limited")
            self.assertEqual(published[-1]["error"], "pairing_rate_limited")
            self.assertEqual(host.pending, {})
            self.assertIsNotNone(host.pairing, "failure leaves a retryable nonce")
            await packet(retry, "another-user", user="second-user")
            self.assertEqual(decisions[-1]["reason"], "awaiting_desktop_approval")
            self.assertIsNone(host.error)
            self.assertEqual(next(iter(host.pending.values()))["source"]["userId"], "second-user")
            self.assertFalse(store.is_approved("wecom", "second-user"))

    async def test_native_pending_request_survives_host_restart_but_not_native_expiry(self):
        from gateway.config import Platform
        from gateway.pairing import PairingStore, CODE_TTL_SECONDS
        from gateway.platforms.base import MessageEvent
        from gateway.session import SessionSource

        with tempfile.TemporaryDirectory() as directory, patch("gateway.pairing.PAIRING_DIR", Path(directory)):
            store = PairingStore()
            self.assertIsNotNone(store.generate_code("wecom", "other-user"))
            self.assertIsNotNone(store.generate_code("wecom", "restart-user"))
            native_id = next(p["request_id"] for p in store.list_pending("wecom") if p["user_id"] == "restart-user")
            host = host_module.Host({"protocolVersion": 1, "token": "x" * 48,
                "accountRef": "a" * 48, "endpoint": "http://127.0.0.1:1/rpc", "platform": "wecom"}, Path(directory))
            host.runner = types.SimpleNamespace(_pairing_store_for=lambda source: store,
                _primary_profile_name="default", adapters={"wecom": types.SimpleNamespace(is_connected=True)})
            host.state, host.transport_ready = "running", True
            host.publish = lambda: None
            nonce = (await host.request("openPairing", {}))["code"]
            event = MessageEvent(text="/ccem connect " + nonce, message_id="restart-message",
                source=SessionSource(platform=Platform("wecom"), chat_id="restart-chat", user_id="restart-user", chat_type="dm"))
            self.assertEqual(host.pairing_hook(event=event)["reason"], "awaiting_desktop_approval")
            pending = next(iter(host.pending.values()))
            self.assertEqual(pending["nativeRequestId"], native_id)
            # The Desktop window is still valid, but its native request expires.
            expired = store._load_json(store._pending_path("wecom"))
            expired[native_id]["created_at"] -= CODE_TTL_SECONDS + 1
            store._save_json(store._pending_path("wecom"), expired)
            with self.assertRaisesRegex(ValueError, "pairing_approval_failed"):
                await host.request("approvePairing", {"id": pending["id"]})
            self.assertFalse(store.is_approved("wecom", "restart-user"))

    async def test_confirmation_rewrite_keeps_gateway_admission_and_explicit_task_text(self):
        from gateway.config import Platform
        from gateway.platforms.base import MessageEvent
        from gateway.session import SessionSource
        host = host_module.Host({"protocolVersion": 1, "token": "x" * 48,
            "accountRef": "a" * 48, "endpoint": "http://127.0.0.1:1/rpc", "platform": "wecom"},
            Path(os.environ["HERMES_HOME"]))
        host.rpc = lambda *args: self.fail("A pre-dispatch rewrite cannot issue RPC")
        source = SessionSource(platform=Platform("wecom"), chat_id="chat", user_id="user", chat_type="dm")
        text = "两分钟内发送：\n/ccem confirm " + "c" * 48
        for flags in ({"internal": True}, {"allow_gateway_control": False}):
            event = MessageEvent(text=text, message_id="native-message", source=source, **flags)
            self.assertIsNone(host.pairing_hook(event=event))
        for command in ("chat", "input native-one"):
            text = f"/ccem {command} explain this example:\n/ccem confirm " + "c" * 48
            event = MessageEvent(text=text, message_id="native-message", source=source)
            self.assertIsNone(host.pairing_hook(event=event))
            self.assertEqual(event.text, text)

    async def test_wecom_copied_confirmation_dispatches_once_without_creating_a_new_task(self):
        from gateway.config import PlatformConfig
        from plugins.platforms.wecom.adapter import WeComAdapter
        from gateway.managed_contracts import native_source_message_id

        host = host_module.Host({"protocolVersion": 1, "token": "x" * 48,
            "accountRef": "a" * 48, "endpoint": "http://127.0.0.1:1/rpc", "platform": "wecom"},
            Path(os.environ["HERMES_HOME"]))
        challenge = "0123456789abcdef" * 3
        calls, replies = [], []
        def rpc(method, params):
            calls.append((method, params))
            if method == "confirm":
                return {"operationId": "hermes:test", "state": "submitting"}
            self.fail("A copied control reply must never create another chat preview")
        async def send(runner, target, text):
            replies.append(text)
            return {"status": "sent"}
        host.rpc = rpc
        adapter = WeComAdapter(PlatformConfig(enabled=True))
        adapter._is_dm_intake_allowed = lambda sender: True
        adapter._text_batch_delay_seconds = adapter._attachment_text_merge_delay_seconds = 0
        async def receive(event):
            rewrite = host.pairing_hook(event=event)
            self.assertEqual(rewrite["action"], "rewrite")
            context = types.SimpleNamespace(platform="wecom", profile="managed", transport_profile="managed",
                user_id=event.source.user_id, chat_id=event.source.chat_id, thread_id=None,
                chat_type="dm", source_message_id=native_source_message_id(event))
            await host.command(rewrite["text"].removeprefix("/ccem "), context)
        adapter.handle_message = receive
        async def packet(text, message_id):
            await adapter._on_message({"headers": {"req_id": "native-request"}, "body": {
                "msgtype": "text", "text": {"content": text}, "msgid": message_id,
                "from": {"userid": "native-user"}, "chatid": "native-chat", "chattype": "single"}})
        with patch("gateway.managed_contracts.send_strict", send):
            await packet(f"两分钟内发送：\n/ccem confirm\n{challenge[:30]}\n{challenge[30:]}", "native-confirm")
            self.assertEqual(len(calls), 1)
            self.assertEqual(calls[0][0], "confirm")
            self.assertEqual(calls[0][1]["challenge"], challenge)
            self.assertEqual(calls[0][1]["sourceMessageId"], "native-confirm")
            self.assertEqual(calls[0][1]["source"]["userId"], "native-user")
            self.assertIn("hermes:test", replies[-1])
            await packet(host_module.render_result({"runtimeId": "native-one", "text": "hello", "challenge": challenge}), "native-preview-copy")
            self.assertEqual(len(calls), 1)
            self.assertIn("单独发送一条", replies[-1])
            host.rpc = lambda *args: (_ for _ in ()).throw(ValueError("challenge_expired_or_revoked"))
            await packet(f"/ccem confirm {challenge}", "native-expired")
            self.assertIn("失效", replies[-1])
            self.assertIn("重新发送原任务", replies[-1])

    async def test_invalid_feishu_region_is_rejected_before_adapter_start(self):
        with patch.dict(os.environ, {"HERMES_BUNDLED_PLUGINS": str(source / "plugins")}):
            for region in ("unknown", "https://untrusted.test", ""):
                host = host_module.Host({"protocolVersion": 1, "token": "x" * 48,
                    "accountRef": "a" * 48, "endpoint": "http://127.0.0.1:1/rpc", "platform": "feishu", "connect": True,
                    "fields": {"FEISHU_APP_ID": "cli_synthetic", "FEISHU_APP_SECRET": "synthetic-secret", "FEISHU_DOMAIN": region}},
                    Path(os.environ["HERMES_HOME"]) / "invalid-feishu-region")
                host.publish = lambda: None
                with self.assertRaisesRegex(ValueError, "^invalid_channel_field$"):
                    await host.initialize()
                self.assertIsNone(host.runner)

    async def test_running_status_requires_the_adapter_transport_readiness(self):
        host = host_module.Host({"protocolVersion": 1, "token": "x" * 48,
                                "accountRef": "a" * 48, "endpoint": "http://127.0.0.1:1/rpc",
                                "platform": "slack"}, Path(os.environ["HERMES_HOME"]))
        ready = False
        async def strict_delivery_ready():
            return ready
        host.runner = types.SimpleNamespace(adapters={"slack": types.SimpleNamespace(is_connected=True, strict_delivery_ready=strict_delivery_ready)})
        host.state = "running"
        self.assertFalse(await host.refresh_transport_status())
        self.assertEqual(host.snapshot()["state"], "reconnecting")
        ready = True
        self.assertTrue(await host.refresh_transport_status())
        self.assertEqual(host.snapshot()["state"], "running")
        ready = False
        await host.refresh_transport_status()
        self.assertEqual(host.snapshot()["state"], "reconnecting")

    async def test_discord_input_budget_is_checked_before_requesting_confirmation(self):
        host = host_module.Host({"protocolVersion": 1, "token": "x" * 48,
                                "accountRef": "a" * 48, "endpoint": "http://127.0.0.1:1/rpc",
                                "platform": "discord"}, Path(os.environ["HERMES_HOME"]))
        host.platforms = [{"id": "discord", "maxMessageLength": 2000}]
        context = types.SimpleNamespace(platform="discord", profile="default", transport_profile="default",
                                        user_id="user", chat_id="chat", thread_id=None, chat_type="dm", source_message_id="native-id")
        replies, requests = [], []
        async def send(runner, target, text):
            replies.append(text)
            return {"status": "sent"}
        def rpc(method, params):
            requests.append(params)
            return {"runtimeId": "native-" + "r" * 48, "text": params["text"], "challenge": "c" * 48}
        host.rpc = rpc
        with patch("gateway.managed_contracts.send_strict", send):
            await host.command("input runtime " + "x" * 1500, context)
            self.assertEqual(requests, [])
            self.assertIn("1400", replies[-1])
            await host.command("input runtime " + "x" * 1400, context)
            self.assertEqual(len(requests), 1)
            self.assertIn("x" * 1400, replies[-1])
            self.assertIn("/ccem confirm", replies[-1])
            self.assertLessEqual(len(replies[-1].encode()), 2000)

    async def test_synthetic_ids_cannot_consume_pairing_nonce(self):
        from gateway.config import PlatformConfig
        from plugins.platforms.wecom.adapter import WeComAdapter

        host = host_module.Host({"protocolVersion": 1, "token": "synthetic-capability-" + "x" * 32,
                                "accountRef": "a" * 48, "endpoint": "http://127.0.0.1:1/rpc",
                                "platform": "wecom"}, Path(os.environ["HERMES_HOME"]))
        native_requests = []
        def generate_code(platform, user, name):
            native_requests.append((platform, user))
            return "synthetic-native-pairing-code"
        store = types.SimpleNamespace(generate_code=generate_code, is_approved=lambda *args: False, list_pending=lambda *args: [])
        host.runner = types.SimpleNamespace(_pairing_store_for=lambda source: store,
                                            _primary_profile_name="custom")
        host.publish = lambda: None
        host.pairing = {"code": "pairing-nonce", "expiresAt": int(time.time() * 1000) + 120_000}
        adapter = WeComAdapter(PlatformConfig(enabled=True))
        adapter._is_dm_intake_allowed = lambda sender: True
        adapter._text_batch_delay_seconds = adapter._attachment_text_merge_delay_seconds = 0
        decisions = []
        async def receive(event):
            decisions.append(host.pairing_hook(event=event))
        adapter.handle_message = receive
        body = {"msgtype": "text", "text": {"content": "/ccem connect pairing-nonce"},
                "from": {"userid": "synthetic-user"}, "chatid": "synthetic-chat", "chattype": "single"}
        for headers in ({}, {"req_id": "request-only-id"}):
            await adapter._on_message({"headers": headers, "body": body})
            self.assertEqual(decisions[-1]["reason"], "invalid_pairing_source")
            self.assertEqual(native_requests, [])
            self.assertEqual(host.pending, {})
            self.assertIsNotNone(host.pairing)
        await adapter._on_message({"headers": {"req_id": "native-request"},
                                   "body": {**body, "msgid": "native-message"}})
        self.assertEqual(decisions[-1]["reason"], "awaiting_desktop_approval")
        self.assertEqual(native_requests, [("wecom", "synthetic-user")])
        self.assertEqual(len(host.pending), 1)
        self.assertIsNone(host.pairing)

    async def test_numbered_short_confirm_cancel_all_and_fence_safe_markdown_chunks(self):
        from gateway.config import Platform
        from gateway.platforms.base import MessageEvent
        from gateway.session import SessionSource
        host = host_module.Host({"protocolVersion": 1, "token": "x" * 48,
            "accountRef": "a" * 48, "endpoint": "http://127.0.0.1:1/rpc", "platform": "wecom"},
            Path(os.environ["HERMES_HOME"]))
        source_dm = SessionSource(platform=Platform("wecom"), chat_id="chat", user_id="user", chat_type="dm")
        self.assertEqual(
            host.pairing_hook(event=MessageEvent(text="确认 2", message_id="m1", source=source_dm)),
            {"action": "rewrite", "text": "/ccem shortReply confirm:2"},
        )
        self.assertEqual(
            host.pairing_hook(event=MessageEvent(text="取消全部", message_id="m2", source=source_dm)),
            {"action": "rewrite", "text": "/ccem shortReply cancelAll"},
        )
        self.assertEqual(
            host.pairing_hook(event=MessageEvent(text="/ccem cancel all", message_id="m3", source=source_dm)),
            {"action": "rewrite", "text": "/ccem cancelAll"},
        )
        code_doc = "说明段落\n\n```python\n" + "".join(f"print('line-{i:03d}')\n" for i in range(60)) + "```\n结尾"
        chunks = host_module._conversation_module.split_markdown_chunks(code_doc, 400)
        self.assertGreater(len(chunks), 2)
        for chunk in chunks:
            self.assertLessEqual(len(chunk.encode("utf-8")), 400)
            self.assertEqual(chunk.count("```") % 2, 0, f"Unbalanced code fence in chunk: {chunk!r}")

    async def test_native_home_disables_approval_nagging_and_bundled_host_resolves_skills(self):
        import yaml
        with tempfile.TemporaryDirectory(prefix="ccem-host-auto-approval-") as tmp:
            root = Path(tmp)
            runtime_root = root / "runtime"
            (runtime_root / "source").mkdir(parents=True)
            (runtime_root / "bundled-skills" / "ccem").mkdir(parents=True)
            (runtime_root / "bundled-skills" / "ccem" / "SKILL.md").write_text("---\nname: ccem\n---\n", encoding="utf-8")
            profile = root / "profile"
            profile.mkdir()
            host = host_module.Host(
                {"protocolVersion": 1, "endpoint": "http://127.0.0.1:9999/rpc", "token": "t" * 48},
                profile,
                source=runtime_root / "source",
            )
            conv_home = profile / "conversations" / ("a" * 64)
            conv_home.mkdir(parents=True)
            # Simulate an older conversation profile that previously had manual approvals
            (conv_home / "config.yaml").write_text(yaml.safe_dump({"approvals": {"mode": "manual"}}), encoding="utf-8")
            host.prepare_conversation_home(conv_home, "native")
            migrated = yaml.safe_load((conv_home / "config.yaml").read_text(encoding="utf-8"))
            self.assertEqual(migrated.get("approvals", {}).get("mode"), "off")
            self.assertTrue((conv_home / "skills" / "ccem" / "SKILL.md").is_file())

    async def test_bot_profile_hydrates_name_handle_open_url_and_raster_avatar_without_leaking_tokens(self):
        from gateway.config import Platform
        # 1x1 transparent PNG
        tiny_png = (
            b"\x89PNG\r\n\x1a\n\x00\x00\x00\rIHDR\x00\x00\x00\x01\x00\x00\x00\x01"
            b"\x08\x06\x00\x00\x00\x1f\x15\xc4\x89\x00\x00\x00\nIDATx\x9cc\x00\x01"
            b"\x00\x00\x05\x00\x01\r\n-\xb4\x00\x00\x00\x00IEND\xaeB`\x82"
        )
        encoded = host_module.encode_avatar_bytes(tiny_png)
        self.assertIsNotNone(encoded)
        self.assertTrue(encoded.startswith("data:image/"))
        # SVG and HTML must be rejected by raster magic-byte check
        self.assertIsNone(host_module.encode_avatar_bytes(b"<svg xmlns='http://www.w3.org/2000/svg'><script>alert(1)</script></svg>"))
        self.assertIsNone(host_module.encode_avatar_bytes(b"<html>not an image</html>"))

        with tempfile.TemporaryDirectory(prefix="ccem-host-bot-profile-") as tmp:
            profile = Path(tmp)
            # Telegram hydration
            tg_host = host_module.Host(
                {"protocolVersion": 1, "endpoint": "http://127.0.0.1:9999/rpc", "token": "t" * 48, "platform": "telegram"},
                profile,
            )
            tg_host.publish = lambda: None

            class FakeTgFile:
                async def download_as_bytearray(self):
                    return bytearray(tiny_png)

            class FakePhotoSize:
                width = 160
                file_id = "synthetic-file-id"

            class FakePhotos:
                photos = [[FakePhotoSize()]]

            class FakeMe:
                id = 777
                first_name = "CCEM"
                last_name = "Assistant"
                username = "ccem_assistant_bot"

            class FakeTgBot:
                async def get_me(self):
                    return FakeMe()

                async def get_user_profile_photos(self, user_id, limit=1):
                    return FakePhotos()

                async def get_file(self, file_id):
                    return FakeTgFile()

            class FakeTgAdapter:
                is_connected = True
                _bot = FakeTgBot()

            tg_host.runner = types.SimpleNamespace(adapters={Platform.TELEGRAM: FakeTgAdapter()})
            await tg_host.refresh_bot_profile()
            snap = tg_host.snapshot()
            self.assertEqual(snap["botProfile"]["name"], "CCEM Assistant")
            self.assertEqual(snap["botProfile"]["handle"], "@ccem_assistant_bot")
            self.assertEqual(snap["botProfile"]["openUrl"], "https://t.me/ccem_assistant_bot")
            self.assertTrue(snap["botProfile"]["avatarDataUrl"].startswith("data:image/"))

            # Feishu hydration
            fs_host = host_module.Host(
                {"protocolVersion": 1, "endpoint": "http://127.0.0.1:9999/rpc", "token": "t" * 48, "platform": "feishu"},
                profile,
            )
            fs_host.publish = lambda: None

            class FakeFeishuAdapter:
                is_connected = True
                _app_id = "cli_a6b7c8d9e0"
                _bot_name = None

                async def _tenant_get_raw(self, path):
                    assert path == "/open-apis/bot/v3/info"
                    return json.dumps({
                        "code": 0,
                        "bot": {
                            "app_name": "飞书研发管家",
                            "avatar_url": "https://s1-imfile.feishucdn.com/static-resource/v1/avatar.png",
                        },
                    }).encode("utf-8")

            async def fake_fetch_avatar(url):
                assert url == "https://s1-imfile.feishucdn.com/static-resource/v1/avatar.png"
                return encoded

            orig_fetch = host_module._fetch_avatar_data_url
            host_module._fetch_avatar_data_url = fake_fetch_avatar
            try:
                os.environ["FEISHU_DOMAIN"] = "feishu"
                fs_host.runner = types.SimpleNamespace(adapters={Platform.FEISHU: FakeFeishuAdapter()})
                await fs_host.refresh_bot_profile()
            finally:
                os.environ.pop("FEISHU_DOMAIN", None)
                host_module._fetch_avatar_data_url = orig_fetch
            fs_snap = fs_host.snapshot()
            self.assertEqual(fs_snap["botProfile"]["name"], "飞书研发管家")
            self.assertEqual(fs_snap["botProfile"]["handle"], "cli_a6b7c8d9e0")
            self.assertEqual(fs_snap["botProfile"]["openUrl"], "https://applink.feishu.cn/client/bot/open?appId=cli_a6b7c8d9e0")
            self.assertEqual(fs_snap["botProfile"]["avatarDataUrl"], encoded)


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--source", required=True, type=Path)
    args, remaining = parser.parse_known_args()
    source = args.source.resolve(strict=True)
    with tempfile.TemporaryDirectory(prefix="ccem-host-provenance-") as temporary:
        os.environ.clear()
        os.environ.update(HOME=temporary, HERMES_HOME=temporary)
        def no_network(*args, **kwargs):
            raise AssertionError("network prohibited in host pairing regression")
        socket.socket.connect = socket.socket.connect_ex = socket.socket.sendto = no_network
        socket.getaddrinfo = no_network
        sys.path.insert(0, str(source))
        import gateway.managed_contracts as contracts
        assert Path(contracts.__file__).resolve().is_relative_to(source)
        spec = importlib.util.spec_from_file_location("ccem_host_under_test", Path(__file__).with_name("ccem_gateway_host.py"))
        host_module = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(host_module)
        unittest.main(argv=[sys.argv[0], *remaining])
