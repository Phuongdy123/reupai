"""Exercise ProcessConfigDialog state sync, presets, persistence, reopen resets, all 6 tabs, and DOM geometry."""
import asyncio
import json
import mimetypes
import subprocess
import tempfile
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import urlparse
from playwright.async_api import async_playwright, expect

WEB = Path(__file__).resolve().parents[1]

FIXTURE_TEMPLATE = r'''<!doctype html>
<html lang="vi">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<link rel="stylesheet" href="/src/styles/tokens.css">
<link rel="stylesheet" href="/src/styles/native-components.css">
<link rel="stylesheet" href="/src/styles/local-app.css">
<link rel="stylesheet" href="/src/styles/local-theme.css">
<link rel="stylesheet" href="/src/styles/process-config-polish.css">
<link rel="stylesheet" href="/src/styles/process-editor.css">
<link rel="stylesheet" href="/src/styles/controls.css">
<link rel="stylesheet" href="/src/styles/light-theme.css">
</head>
<body class="theme-xports">
<div id="card" data-video-id="vid_1"><img alt=""></div>
<script type="module">
import { openProcessConfig } from '/src/legacy/process-config-controller.js';
import { createProcessConfigDialog } from '/src/legacy/process-config-dialog.js';

window.processCount = 0;
window.lastProcess = null;
window.enqueueCalls = [];
window.aiCopyrightScans = 0;
window.cleanVideoStateById = {
  vid_cleaned: { status: 'completed', cleaned: true, has_raw_backup: true, progress: 100, zones_count: 1, message: 'Video đã được làm sạch bằng AI.' },
  vid_fresh: { status: 'idle', cleaned: false, has_raw_backup: false, has_checkpoint: false },
};
window.uiStateStore = {};

window.reupEngineClient = {
  health: { version: '0.2.55', capabilities: { reviewed_translations: true, translation_model_selection: true } },
  mediaUrl: async () => __MEDIA_URL__,
  request: async (path) => {
    if (path === '/api/bgm/preview') {
      return new Response(new Blob(['RIFF'], { type: 'audio/wav' }), { status: 200 });
    }
    return new Response('{}', { status: 200, headers: { 'Content-Type': 'application/json' } });
  },
  json: async (path, options = {}) => {
    const method = String(options.method || 'GET').toUpperCase();
    if (path.startsWith('/api/library/ui-state/')) {
      const key = path.split('/').pop();
      if (method === 'PUT') {
        const body = JSON.parse(options.body || '{}');
        window.uiStateStore[key] = body.value;
        return { ok: true };
      }
      return { value: window.uiStateStore[key] || null };
    }
    if (path === '/api/desktop/telemetry') {
      return { gpu: 'NVIDIA RTX 4060', has_cuda: true, vram_gb: 8 };
    }
    if (path === '/api/tts/language-packs') {
      return { installed: ['vi', 'en', 'zh', 'ja', 'ko'] };
    }
    if (path === '/api/copyright/check') {
      window.aiCopyrightScans += 1;
      return {
        overall_risk: 'high',
        overall_score: 88,
        music_risk: 'high',
        music_score: 90,
        visual_risk: 'medium',
        visual_score: 48,
        detected_music: 'Phát hiện nhạc nền thương mại OST Test',
        warnings: ['⚠️ AI phát hiện giai điệu bài hát bản quyền trong âm thanh gốc.'],
        recommendations: ['Hạ âm lượng gốc về 5% và dùng Lồng tiếng AI.'],
        ai_scanned: true,
        scan_note: 'Đã quét sâu Nhạc & Hình bằng AI.',
      };
    }
    if (path === '/api/studio/analyze-characters') {
      return {
        used_vision: true,
        characters: [
          { name: 'Tiêu Viêm', gender: 'male', suggested_voice: 'Hải Đăng', pitch_st: 0, appearance: 'Áo đen' },
          { name: 'Huân Nhi', gender: 'female', suggested_voice: 'Trúc Ly', pitch_st: 1, appearance: 'Áo xanh' },
        ],
        cue_map: {},
      };
    }
    if (path.startsWith('/api/video/clean-all/')) {
      const id = decodeURIComponent(path.split('/').pop().split('?')[0]);
      window.cleanVideoStateById[id] = {
        status: 'completed', cleaned: true, has_raw_backup: true, progress: 100, zones_count: 1,
        message: 'Video đã được làm sạch bằng AI.',
      };
      return window.cleanVideoStateById[id];
    }
    if (path.startsWith('/api/video/clean-status/')) {
      const id = decodeURIComponent(path.split('/').pop().split('?')[0]);
      return window.cleanVideoStateById[id] || { status: 'idle', cleaned: false, has_raw_backup: false };
    }
    if (path.startsWith('/api/video/restore-raw/')) {
      const id = decodeURIComponent(path.split('/').pop().split('?')[0]);
      window.cleanVideoStateById[id] = { status: 'idle', cleaned: false, has_raw_backup: false };
      return { ok: true };
    }
    if (path.startsWith('/api/preview/subtitles/')) {
      return { lines: [{ id: 1, start: 0.2, end: 1.6, text: '旁白注释' }] };
    }
    if (path.startsWith('/api/preview/transcript/')) {
      return { status: 'complete', progress: 100, lines: [{ id: 1, start: 0.1, end: 1.4, text: '你好世界' }] };
    }
    if (path === '/api/preview/subtitle-translation') {
      const body = JSON.parse(options.body || '{}');
      return { translations: (body.lines || []).map((l) => ({ id: l.id, text: 'Xin chào thế giới' })) };
    }
    if (path === '/api/assistant') {
      return {
        answer: 'Gợi ý cấu hình tối ưu với Box tím và âm gốc 10%.',
        settings: { subtitle_style: 'box', subtitle_box_color: '#7c3aed', original_volume: 0.1 },
      };
    }
    if (path === '/api/glossary/auto-extract') {
      return { glossary_text: '萧炎 = Tiêu Viêm', message: 'Đã trích xuất 1 thuật ngữ.' };
    }
    if (path.startsWith('/api/desktop/queue/')) {
      window.enqueueCalls.push(JSON.parse(options.body || '{}'));
      return { ok: true, id: 'queue_1' };
    }
    return {};
  },
};

window.openConfig = async (overrides = {}, mode = 'voiceover') => {
  const card = document.getElementById('card');
  const video = {
    video_id: overrides.video_id || 'vid_1',
    title: overrides.title || 'Review phim hành động tập 1',
    url: overrides.url || 'https://www.bilibili.com/video/BV1xx411c7mD',
    channel: 'default',
    downloaded: overrides.downloaded !== undefined ? overrides.downloaded : true,
    duration_seconds: 120,
    width: 1280,
    height: 720,
    ...overrides,
  };
  card.dataset.videoId = video.video_id;
  await openProcessConfig(video, card, mode, {
    document,
    window,
    localStorage,
    uiIcon: () => '',
    formatDuration: (s) => `${Math.round(Number(s || 0))}s`,
    formatVideoRatio: ({ width, height }) => `${width}:${height}`,
    processConfigDefaults: () => ({}),
    downloadVideo: async () => {},
    processVideo: (_video, _card, outMode, config) => {
      window.processCount += 1;
      window.lastProcess = { mode: outMode, config };
    },
    ensureProcessConfigDialog: async () => createProcessConfigDialog({ document, uiIcon: () => '' }),
  });
};

window.fixtureReady = true;
</script>
</body>
</html>
'''


async def assert_geometry(page, label_prefix):
    """Verify checkbox horizontal inline alignment, zero clipping, and zero horizontal overflow."""
    # Check global modal horizontal overflow
    overflow = await page.evaluate("""() => {
        const sels = ['#processConfigDialog', '.process-config-dialog', '.process-config-head', '.process-inspector-content', '.process-config-actions'];
        const issues = [];
        for (const sel of sels) {
            const el = document.querySelector(sel);
            if (!el) continue;
            if (el.scrollWidth > el.clientWidth + 2) {
                issues.push(`${sel}: scrollWidth=${el.scrollWidth} > clientWidth=${el.clientWidth}`);
            }
        }
        return issues;
    }""")
    assert not overflow, f"[{label_prefix}] horizontal overflow: {overflow}"

    # Check active panel fits inside .process-inspector-content without horizontal clipping and has bottom breathing room
    panel_issues = await page.evaluate("""() => {
        const content = document.querySelector('.process-inspector-content');
        const panel = document.querySelector('[data-inspector-panel]:not([hidden])');
        if (!content || !panel) return ['missing content or panel'];
        const issues = [];
        const cRect = content.getBoundingClientRect();
        const pRect = panel.getBoundingClientRect();
        if (pRect.right > cRect.right + 2) {
            issues.push(`panel right ${pRect.right.toFixed(1)} > content right ${cRect.right.toFixed(1)}`);
        }
        const padB = Math.max(
            parseFloat(getComputedStyle(content).paddingBottom || '0'),
            parseFloat(getComputedStyle(panel).paddingBottom || '0'),
        );
        if (padB < 18) {
            issues.push(`bottom padding too small: ${padB}px`);
        }
        content.scrollTop = content.scrollHeight;
        const interactive = [...panel.querySelectorAll('button, input, select, textarea')].filter(el => {
            if (el.hidden || el.type === 'hidden') return false;
            const st = getComputedStyle(el);
            return st.display !== 'none' && st.visibility !== 'hidden' && el.getBoundingClientRect().height > 0;
        });
        if (interactive.length) {
            const last = interactive[interactive.length - 1];
            const lRect = last.getBoundingClientRect();
            const cRectAfter = content.getBoundingClientRect();
            if (lRect.bottom > cRectAfter.bottom + 2) {
                issues.push(`last control #${last.id || last.tagName} clipped at bottom: ${lRect.bottom.toFixed(1)} > ${cRectAfter.bottom.toFixed(1)}`);
            }
        }
        content.scrollTop = 0;
        return issues;
    }""")
    assert not panel_issues, f"[{label_prefix}] panel clipping/spacing issues: {panel_issues}"


async def assert_checkboxes_inline(page, tab_name, checkbox_ids, context_tag):
    """Verify every checkbox aligns horizontally inline with its <span> label and does not overlap/clip."""
    issues = await page.evaluate("""(ids) => {
        const content = document.querySelector('.process-inspector-content');
        const cRect = content?.getBoundingClientRect();
        const problems = [];
        for (const id of ids) {
            const cb = document.getElementById(id);
            if (!cb) { problems.push(`#${id}: missing`); continue; }
            const label = cb.closest('label');
            if (!label) { problems.push(`#${id}: missing parent <label>`); continue; }
            const span = label.querySelector('span');
            if (!span) { problems.push(`#${id}: bare text node not wrapped in <span>`); continue; }
            const cbRect = cb.getBoundingClientRect();
            const labelRect = label.getBoundingClientRect();
            const range = document.createRange();
            range.selectNodeContents(span);
            const firstLineRect = range.getClientRects()[0] || span.getBoundingClientRect();
            if (cbRect.width < 12 || cbRect.width > 26 || cbRect.height < 12 || cbRect.height > 26) {
                problems.push(`#${id}: unexpected checkbox box ${cbRect.width.toFixed(1)}x${cbRect.height.toFixed(1)}`);
            }
            if (cbRect.right > firstLineRect.left + 2) {
                problems.push(`#${id}: checkbox right (${cbRect.right.toFixed(1)}) > span left (${firstLineRect.left.toFixed(1)}) — stacked or overlapping`);
            }
            const cbCenterY = cbRect.top + cbRect.height / 2;
            const lineCenterY = firstLineRect.top + firstLineRect.height / 2;
            if (Math.abs(cbCenterY - lineCenterY) > 14) {
                problems.push(`#${id}: vertical misalignment |${cbCenterY.toFixed(1)} - ${lineCenterY.toFixed(1)}| > 14px`);
            }
            if (cRect && labelRect.right > cRect.right + 2) {
                problems.push(`#${id}: label overflows inspector right (${labelRect.right.toFixed(1)} > ${cRect.right.toFixed(1)})`);
            }
        }
        return problems;
    }""", checkbox_ids)
    assert not issues, f"[{context_tag}][tab={tab_name}] checkbox alignment issues: {issues}"


async def run():
    with tempfile.TemporaryDirectory() as folder:
        media_path = Path(folder) / "preview.mp4"
        subprocess.run(
            [
                "ffmpeg", "-v", "error", "-f", "lavfi", "-i", "color=c=navy:s=640x360:d=2",
                "-f", "lavfi", "-i", "anullsrc=r=44100:cl=stereo", "-t", "2",
                "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", "-movflags", "+faststart",
                str(media_path),
            ],
            check=True,
        )
        media_bytes = media_path.read_bytes()

        class Handler(BaseHTTPRequestHandler):
            def log_message(self, *args):
                pass

            def do_GET(self):
                path = urlparse(self.path).path
                if path == "/fixture":
                    html = FIXTURE_TEMPLATE.replace("__MEDIA_URL__", json.dumps(f"http://127.0.0.1:{self.server.server_port}/media.mp4"))
                    return self._send(html.encode("utf-8"), "text/html; charset=utf-8")
                if path == "/media.mp4":
                    return self._send(media_bytes, "video/mp4")
                if path.startswith("/src/"):
                    target = WEB / path.lstrip("/")
                    if not target.is_file():
                        self.send_error(404)
                        return
                    mime = "text/javascript; charset=utf-8" if target.suffix == ".js" else (mimetypes.guess_type(str(target))[0] or "application/octet-stream")
                    return self._send(target.read_bytes(), mime)
                self.send_error(404)

            def _send(self, data, mime, status=200):
                self.send_response(status)
                self.send_header("Content-Type", mime)
                self.end_headers()
                try:
                    self.wfile.write(data)
                except (ConnectionAbortedError, BrokenPipeError, ConnectionResetError):
                    pass

        server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        threading.Thread(target=server.serve_forever, daemon=True).start()
        base = f"http://127.0.0.1:{server.server_port}"
        checks = []

        try:
            async with async_playwright() as pw:
                browser = await pw.chromium.launch(channel="chrome", headless=True)
                context = await browser.new_context(viewport={"width": 1440, "height": 900})
                page = await context.new_page()

                page_errors = []
                console_errors = []
                http_404s = []
                page.on("pageerror", lambda err: page_errors.append(str(err)))
                page.on("console", lambda msg: console_errors.append(msg.text) if msg.type == "error" else None)
                page.on("response", lambda res: http_404s.append(f"{res.status} {res.url}") if res.status == 404 else None)

                await page.route("**/*", lambda route: route.continue_() if route.request.url.startswith(base + "/") else route.abort())
                await page.goto(base + "/fixture")
                await page.wait_for_function("window.fixtureReady")
                # Dismiss onboarding tour cleanly for consistent initial state
                await page.evaluate("localStorage.setItem('reupai:process-tour-done', '1')")

                # --------------------------------------------------------------
                # 1. R1: Mode & output_format consistency across header/summary/CTA
                # --------------------------------------------------------------
                await page.evaluate("openConfig({ video_id: 'vid_fresh' }, 'voiceover')")
                await page.wait_for_function("document.getElementById('processConfigDialog')?.dataset.previewState === 'ready'")

                await expect(page.locator("#processConfigMode")).to_have_text("Voice + Vietsub")
                await expect(page.locator('[data-output-summary="mode"]')).to_contain_text("Vietsub + Voice")
                await expect(page.locator("#runProcessConfig")).to_contain_text("Bắt đầu xử lý")
                await expect(page.locator('[data-output-summary-row="voice"]')).to_be_visible()
                await expect(page.locator("#processShowcaseSubBar")).to_be_visible()
                await page.locator("#processInspectorTabAudio").click()
                await expect(page.locator("#processVoiceField")).to_be_visible()

                # Switch to SRT output format in Tab SRT
                await page.locator("#processInspectorTabOcr").click()
                await page.locator("#processOutputFormat").select_option("srt")
                await expect(page.locator("#processConfigMode")).to_have_text("Chỉ file SRT")
                await expect(page.locator('[data-output-summary="mode"]')).to_contain_text("Chỉ SRT")
                await expect(page.locator("#runProcessConfig")).to_contain_text("Xuất file SRT")
                await expect(page.locator('[data-output-summary-row="voice"]')).to_be_hidden()
                await expect(page.locator("#processShowcaseSubBar")).to_be_hidden()
                await page.locator("#processInspectorTabAudio").click()
                await expect(page.locator("#processVoiceField")).to_be_hidden()

                # Switch back to video -> voiceover restored cleanly
                await page.locator("#processInspectorTabOcr").click()
                await page.locator("#processOutputFormat").select_option("video")
                await expect(page.locator("#processConfigMode")).to_have_text("Voice + Vietsub")
                await expect(page.locator('[data-output-summary="mode"]')).to_contain_text("Vietsub + Voice")
                await expect(page.locator("#runProcessConfig")).to_contain_text("Bắt đầu xử lý")
                await expect(page.locator("#processShowcaseSubBar")).to_be_visible()

                # Also verify subtitle mode consistency
                await page.evaluate("openConfig({ video_id: 'vid_fresh' }, 'subtitle')")
                await expect(page.locator("#processConfigMode")).to_have_text("Vietsub")
                await expect(page.locator('[data-output-summary="mode"]')).to_contain_text("Vietsub")
                await expect(page.locator('[data-output-summary-row="voice"]')).to_be_hidden()
                await expect(page.locator("#processShowcaseSubBar")).to_be_visible()
                await page.locator("#processInspectorTabAudio").click()
                await expect(page.locator("#processVoiceField")).to_be_hidden()

                # Verify Wizard Step 5 CTA stays in sync with output_format
                await page.locator("#processFlowWizardBtn").click()
                await page.locator('.process-wizard-step[data-wizard-step="5"]').click()
                await expect(page.locator("#runProcessConfig")).to_contain_text("Bước 5 · Xuất video ngay")
                await page.locator("#processInspectorTabOcr").click()
                await page.locator("#processOutputFormat").select_option("srt")
                await expect(page.locator("#runProcessConfig")).to_contain_text("Bước 5 · Xuất file SRT")
                await page.locator("#processOutputFormat").select_option("video")
                await expect(page.locator("#runProcessConfig")).to_contain_text("Bước 5 · Xuất video ngay")
                await page.locator("#processFlowQuickBtn").click()
                checks.append("R1: Header, summary, CTA (quick & wizard step 5), voice controls, and stage subbar stay consistent across voiceover/subtitle/srt")

                # --------------------------------------------------------------
                # 2. R1: Live Copyright volume sync (before AND after AI scan)
                # --------------------------------------------------------------
                await page.evaluate("openConfig({ video_id: 'vid_fresh' }, 'voiceover')")
                await page.locator("#processInspectorTabAudio").click()
                vol = page.locator("#processOriginalVolume")
                await vol.fill("1")
                await vol.dispatch_event("input")
                await vol.dispatch_event("change")
                await expect(page.locator('output[data-for="processOriginalVolume"]')).to_have_text("100%")
                await expect(page.locator("#processCopyrightWarnings")).to_contain_text("Âm lượng gốc đang để khá cao (100%)")

                # Drop to 5% -> warning clears immediately
                await vol.fill("0.05")
                await vol.dispatch_event("input")
                await expect(page.locator('output[data-for="processOriginalVolume"]')).to_have_text("5%")
                await expect(page.locator("#processCopyrightWarnings")).not_to_contain_text("Âm lượng gốc đang để khá cao")

                # Raise back to 100% -> warning restores
                await vol.fill("1")
                await vol.dispatch_event("input")
                await expect(page.locator("#processCopyrightWarnings")).to_contain_text("Âm lượng gốc đang để khá cao (100%)")

                # Trigger AI deep scan, then lower to 5% -> high-volume warning must clear even with AI scan active!
                await page.locator("#processCopyrightScanBtn").click()
                await page.wait_for_function("window.aiCopyrightScans === 1")
                await expect(page.locator("#processCopyrightWarnings")).to_contain_text("AI phát hiện giai điệu bài hát bản quyền")
                await vol.fill("0.05")
                await vol.dispatch_event("input")
                await expect(page.locator("#processCopyrightWarnings")).not_to_contain_text("Âm lượng gốc đang để khá cao")
                await vol.fill("1")
                await vol.dispatch_event("input")
                await expect(page.locator("#processCopyrightWarnings")).to_contain_text("Âm lượng gốc đang để khá cao (100%)")
                await expect(page.locator("#processCopyrightWarnings")).to_contain_text("AI phát hiện giai điệu bài hát bản quyền")

                # Test Shorts quick button (must set 'shorts' and ensure output_format 'video')
                await page.locator("#processInspectorTabOcr").click()
                await page.locator("#processOutputFormat").select_option("srt")
                await page.locator("#processShortsQuickBtn").click()
                await expect(page.locator("#processAspectRatio")).to_have_value("shorts")
                await expect(page.locator("#processOutputFormat")).to_have_value("video")
                await expect(page.locator("#processConfigMode")).to_have_text("Voice + Vietsub")
                checks.append("R1: Copyright volume sync updates immediately before/after AI scan; Shorts quick preset sets 'shorts' + 'video'")

                # --------------------------------------------------------------
                # 3. R2: Built-in style presets & mode/submission consistency
                # --------------------------------------------------------------
                await page.evaluate("localStorage.clear(); window.uiStateStore = {}; localStorage.setItem('reupai:process-tour-done', '1');")
                await page.evaluate("openConfig({ video_id: 'vid_fresh' }, 'voiceover')")
                await page.wait_for_function("document.getElementById('processConfigDialog')?.dataset.previewState === 'ready'")
                await page.locator("#processInspectorTabPresets").click()
                tpl_select = page.locator("#processStyleTemplateSelect")
                option_values = await tpl_select.evaluate("el => [...el.options].map(o => o.value).filter(Boolean)")
                for expected_id in [
                    "builtin_anime_purple",
                    "builtin_review_karaoke",
                    "builtin_shorts_tiktok",
                    "builtin_xianxia_jade",
                    "builtin_bilingual_cinema",
                    "builtin_boss_fb",
                ]:
                    assert expected_id in option_values, f"Missing built-in preset {expected_id} in {option_values}"
                assert not await tpl_select.evaluate("el => el.options[0].textContent.includes('Chưa có Mẫu Video AI nào')")

                # Select builtin_bilingual_cinema (mode: 'subtitle')
                await tpl_select.select_option("builtin_bilingual_cinema")
                await expect(page.locator("#processConfigMode")).to_have_text("Vietsub")
                await expect(page.locator('[data-output-summary="mode"]')).to_contain_text("Vietsub")
                await expect(page.locator('[data-output-summary-row="voice"]')).to_be_hidden()
                await page.locator("#processInspectorTabAudio").click()
                await expect(page.locator("#processVoiceField")).to_be_hidden()

                # Submit and verify submission payload mode is 'subtitle'
                await page.evaluate("window.processCount = 0")
                await page.locator("#runProcessConfig").click()
                await page.wait_for_function("window.processCount === 1")
                assert await page.evaluate("window.lastProcess.mode") == "subtitle"
                assert await page.evaluate("window.lastProcess.config.output_format") == "video"

                # Reopen, select builtin_anime_purple (mode: 'voiceover'), submit -> mode is 'voiceover'
                await page.evaluate("openConfig({ video_id: 'vid_fresh' }, 'subtitle')")
                await page.locator("#processInspectorTabPresets").click()
                await page.locator("#processStyleTemplateSelect").select_option("builtin_anime_purple")
                await expect(page.locator("#processConfigMode")).to_have_text("Voice + Vietsub")
                await expect(page.locator('[data-output-summary="mode"]')).to_contain_text("Vietsub + Voice")
                await expect(page.locator('[data-output-summary-row="voice"]')).to_be_visible()
                await page.locator("#processInspectorTabAudio").click()
                await expect(page.locator("#processVoiceField")).to_be_visible()
                await page.locator("#runProcessConfig").click()
                await page.wait_for_function("window.processCount === 2")
                assert await page.evaluate("window.lastProcess.mode") == "voiceover"
                checks.append("R2: Built-in style presets populate without custom templates and switch mode & submission payload accurately")

                # --------------------------------------------------------------
                # 4. R1 & R2: Remembered flags persist while transient fields ('srt', 'video_subtitles') strip on reopen
                # --------------------------------------------------------------
                await page.evaluate("localStorage.clear(); window.uiStateStore = {}; localStorage.setItem('reupai:process-tour-done', '1');")
                await page.evaluate("openConfig({ video_id: 'vid_fresh' }, 'voiceover')")
                await page.wait_for_function("document.getElementById('processConfigDialog')?.dataset.previewState === 'ready'")
                await page.locator("#processInspectorTabSubtitles").click()
                await page.locator("#processSubtitleKeywordHighlight").check()
                await page.locator("#processBilingualBurnIn").check()

                await page.locator("#processInspectorTabAudio").click()
                await page.locator("#processAudioDucking").uncheck()
                await page.locator("#processVoiceLoudnorm").check()
                await page.locator("#processDubbingLengthSync").uncheck()
                await page.locator("#processAutoCharacterVision").check()

                await page.locator("#processInspectorTabOcr").click()
                await page.locator("#processSrtLanguageMode").select_option("bilingual_script")
                await page.locator("#processTranscriptSource").select_option("video_subtitles")
                await page.locator("#processOutputFormat").select_option("srt")

                # Provide an OCR region via toggle picker or direct fields? Submit with audio? Wait:
                # For video_subtitles, onsubmit requires selectedRect; let's select region on stage via picker drag!
                await page.locator("#toggleProcessPicker").click()
                canvas = page.locator("#processPreviewCanvas")
                await canvas.scroll_into_view_if_needed()
                canvas_box = await canvas.bounding_box()
                await page.mouse.move(canvas_box["x"] + 40, canvas_box["y"] + 40)
                await page.mouse.down()
                await page.mouse.move(canvas_box["x"] + 220, canvas_box["y"] + 120, steps=5)
                await page.mouse.up()
                await page.locator("#toggleProcessPicker").click()

                await page.evaluate("window.processCount = 0")
                await page.locator("#runProcessConfig").click()
                await page.wait_for_function("window.processCount === 1")
                assert await page.evaluate("window.lastProcess.config.output_format") == "srt"
                assert await page.evaluate("window.lastProcess.config.transcript_source") == "video_subtitles"

                # Verify reup.process.lastConfig.v1 does NOT retain 'srt' or 'video_subtitles'
                last_cfg = await page.evaluate("JSON.parse(localStorage.getItem('reup.process.lastConfig.v1') || 'null')")
                assert last_cfg and last_cfg.get("config"), "Expected lastConfig saved"
                assert last_cfg["config"].get("processOutputFormat") != "srt", f"lastConfig leaked srt: {last_cfg['config']}"
                assert last_cfg["config"].get("processTranscriptSource") != "video_subtitles", f"lastConfig leaked video_subtitles: {last_cfg['config']}"

                # Reopen on next video: transient fields reset, remembered flags persist!
                await page.evaluate("openConfig({ video_id: 'vid_fresh_2' }, 'voiceover')")
                await expect(page.locator("#processOutputFormat")).to_have_value("video")
                await expect(page.locator("#processTranscriptSource")).to_have_value("audio")
                await expect(page.locator("#processConfigMode")).to_have_text("Voice + Vietsub")
                await expect(page.locator("#processSrtLanguageMode")).to_have_value("bilingual_script")
                await expect(page.locator("#processSubtitleKeywordHighlight")).to_be_checked()
                await expect(page.locator("#processBilingualBurnIn")).to_be_checked()
                await expect(page.locator("#processAudioDucking")).not_to_be_checked()
                await expect(page.locator("#processVoiceLoudnorm")).to_be_checked()
                await expect(page.locator("#processDubbingLengthSync")).not_to_be_checked()
                await expect(page.locator("#processAutoCharacterVision")).to_be_checked()
                checks.append("R1/R2: Remembered flags persist across reopen while transient srt/video_subtitles are stripped from lastConfig")

                # --------------------------------------------------------------
                # 5. R1/R4: Reopening from expanded/cleaned/secondary-sub video resets UI cleanly
                # --------------------------------------------------------------
                await page.evaluate("openConfig({ video_id: 'vid_cleaned' }, 'voiceover')")
                await page.wait_for_function("document.getElementById('processConfigDialog')?.dataset.previewState === 'ready'")
                await expect(page.locator("#processCleanVideoRestoreBtn")).to_be_visible()
                await expect(page.locator("#processCleanVideoDownloadBtn")).to_be_visible()

                # Trigger secondary-sub scan in Tùy chọn nâng cao
                await page.locator(".process-more-disclosure > summary").click()
                await page.locator("#processSecondarySubPanel > summary").click()
                await page.locator("#processSecondarySubX").fill("10")
                await page.locator("#processSecondarySubY").fill("10")
                await page.locator("#processSecondarySubWidth").fill("120")
                await page.locator("#processSecondarySubHeight").fill("40")
                await page.locator("#processScanSecondarySubBtn").click()
                await expect(page.locator("#processSecondarySubPreviewList")).to_be_visible()

                # Expand stage and close while expanded
                await page.locator("#processExpandStageBtn").click()
                await expect(page.locator("#processConfigShowcase")).to_have_class(__import__("re").compile("is-stage-expanded"))
                await page.keyboard.press("Escape")
                await expect(page.locator("#processConfigDialog")).not_to_be_visible()

                await page.evaluate("openConfig({ video_id: 'vid_fresh' }, 'voiceover')")
                await page.wait_for_function("document.getElementById('processConfigDialog')?.dataset.previewState === 'ready'")
                await expect(page.locator("#processConfigShowcase")).not_to_have_class(__import__("re").compile("is-stage-expanded"))
                await expect(page.locator("#processCleanVideoRestoreBtn")).to_be_hidden()
                await expect(page.locator("#processCleanVideoDownloadBtn")).to_be_hidden()
                await expect(page.locator("#processCleanVideoProgress")).to_be_hidden()
                await expect(page.locator("#processSecondarySubPreviewList")).to_be_hidden()
                checks.append("R1/R4: Reopening onto a fresh non-cleaned video cleanly resets stage expansion, clean-video UI, and secondary-sub preview")

                # --------------------------------------------------------------
                # 6. R2: Exercise all 6 tabs, stage sub-bar, subtitle live preview, character roster, AI & More disclosures
                # --------------------------------------------------------------
                # Stage sub-bar controls
                await page.locator("#processToggleStageSubBtn").click()
                await expect(page.locator("#processToggleStageSubBtn")).to_have_attribute("aria-pressed", "true")
                await page.locator('#processShowcaseStyleChips button[data-sub-style="neon"]').click()
                await page.locator('#processShowcaseEraseChips button[data-erase-mode="delogo"]').click()
                await page.locator("#processToggleStageSecSubBtn").click()
                await expect(page.locator("#processToggleStageSecSubBtn")).to_have_attribute("aria-pressed", "true")

                # Left-panel AI disclosure
                await page.locator(".process-ai-disclosure > summary").click()
                await page.locator("#processAiPrompt").fill("Tối ưu box tím")
                await page.locator("#processAiGenerate").click()
                await expect(page.locator("#processAiApply")).to_be_visible()
                await page.locator("#processAiApply").click()

                # Tab Video
                await page.locator("#processInspectorTabVideo").click()
                await expect(page.locator("#processInspectorVideo")).to_be_visible()

                # Tab Phụ đề + live preview
                await page.locator("#processInspectorTabSubtitles").click()
                await expect(page.locator("#processInspectorSubtitles")).to_be_visible()
                await page.locator('#processSubStyleChips button[data-sub-style="cinema"]').click()
                await expect(page.locator("#processSubPreviewStage")).to_have_attribute("data-style", "cinema")

                # Tab SRT
                await page.locator("#processInspectorTabOcr").click()
                await expect(page.locator("#processInspectorOcr")).to_be_visible()

                # Tab Âm thanh + Character Roster
                await page.locator("#processInspectorTabAudio").click()
                await expect(page.locator("#processInspectorAudio")).to_be_visible()
                await page.locator("#processAnalyzeCharactersBtn").click()
                await expect(page.locator("#processCharacterRosterList")).to_be_visible()
                assert await page.locator("#processCharacterRosterList .process-character-roster-row").count() == 2

                # Tab Cấu hình
                await page.locator("#processInspectorTabPresets").click()
                await expect(page.locator("#processInspectorPresets")).to_be_visible()

                # Tab Nâng cao
                await page.locator("#processInspectorTabAdvanced").click()
                await expect(page.locator("#processInspectorAdvanced")).to_be_visible()
                await page.locator("#processAutoExtractGlossaryBtn").click()
                await expect(page.locator("#processGlossary")).to_have_value("萧炎 = Tiêu Viêm")
                checks.append("R2: All 6 inspector tabs, stage sub-bar, subtitle live preview, character roster, and disclosures work cleanly")

                # --------------------------------------------------------------
                # 7. R3 & R4: DOM Geometry across 1440x900, 1024x768, 390x844, and light theme
                # --------------------------------------------------------------
                matrix = [
                    ("1440x900-dark", 1440, 900, None),
                    ("1024x768-dark", 1024, 768, None),
                    ("390x844-dark", 390, 844, None),
                    ("1440x900-light", 1440, 900, "light"),
                    ("390x844-light", 390, 844, "light"),
                ]
                for tag, w, h, theme in matrix:
                    await page.set_viewport_size({"width": w, "height": h})
                    if theme:
                        await page.evaluate(f"document.documentElement.setAttribute('data-theme', '{theme}')")
                    else:
                        await page.evaluate("document.documentElement.removeAttribute('data-theme')")

                    if w <= 640:
                        await expect(page.locator(".process-inspector-rail")).to_have_attribute("aria-orientation", "horizontal")

                    # Check Tab Phụ đề
                    await page.locator("#processInspectorTabSubtitles").click()
                    await assert_geometry(page, f"{tag}-subtitles")
                    await assert_checkboxes_inline(page, "subtitles", ["processSubtitleKeywordHighlight", "processBilingualBurnIn"], tag)

                    # Check Tab Âm thanh (Auto-Ducking checkboxes + Character Roster overflow)
                    await page.locator("#processInspectorTabAudio").click()
                    await assert_geometry(page, f"{tag}-audio")
                    await assert_checkboxes_inline(
                        page,
                        "audio",
                        ["processAudioDucking", "processVoiceLoudnorm", "processDubbingLengthSync", "processAutoCharacterVision"],
                        tag,
                    )
                    roster_overflow = await page.evaluate("""() => {
                        const list = document.getElementById('processCharacterRosterList');
                        if (!list || list.hidden) return [];
                        const lRect = list.getBoundingClientRect();
                        const issues = [];
                        if (list.scrollWidth > list.clientWidth + 2) {
                            issues.push(`roster scrollWidth=${list.scrollWidth} > clientWidth=${list.clientWidth}`);
                        }
                        for (const row of list.querySelectorAll('.process-character-roster-row')) {
                            const rRect = row.getBoundingClientRect();
                            if (rRect.right > lRect.right + 2) {
                                issues.push(`roster row right ${rRect.right.toFixed(1)} > list right ${lRect.right.toFixed(1)}`);
                            }
                        }
                        return issues;
                    }""")
                    assert not roster_overflow, f"[{tag}] character roster overflow: {roster_overflow}"

                    # Check Tab Cấu hình (#processAutoRememberConfig)
                    await page.locator("#processInspectorTabPresets").click()
                    await assert_geometry(page, f"{tag}-presets")
                    await assert_checkboxes_inline(page, "presets", ["processAutoRememberConfig"], tag)

                    # Check Tab Video, SRT, Nâng cao geometry too
                    for tab_id, tab_name in [
                        ("#processInspectorTabVideo", "video"),
                        ("#processInspectorTabOcr", "ocr"),
                        ("#processInspectorTabAdvanced", "advanced"),
                    ]:
                        await page.locator(tab_id).click()
                        await assert_geometry(page, f"{tag}-{tab_name}")

                checks.append("R3/R4: Checkbox inline alignment, zero clipping, and zero overflow verified at 1440x900, 1024x768, 390x844 (dark & light theme)")

                # --------------------------------------------------------------
                # 8. Gate 2 Regressions: preset blur preservation, autoRemember=false reopen reset, #resetProcessConfig roster/template cleanup
                # --------------------------------------------------------------
                await page.set_viewport_size({"width": 1440, "height": 900})
                await page.evaluate("document.documentElement.removeAttribute('data-theme')")
                await page.evaluate("localStorage.clear(); window.uiStateStore = {}; localStorage.setItem('reupai:process-tour-done', '1');")
                await page.evaluate("openConfig({ video_id: 'vid_fresh' }, 'voiceover')")
                await page.wait_for_function("document.getElementById('processConfigDialog')?.dataset.previewState === 'ready'")

                # 8a. Saving & updating a named preset preserves active blur region fields
                more_disc = page.locator(".process-more-disclosure")
                if not await more_disc.evaluate("el => el.open"):
                    await page.locator(".process-more-disclosure > summary").click()
                sub_blur_panel = page.locator(".process-more-disclosure .process-config-advanced").first
                if not await sub_blur_panel.evaluate("el => el.open"):
                    await sub_blur_panel.locator("> summary").click()
                await page.locator("#processBlurPreset").select_option("bottom")
                await page.locator("#processBlurX").fill("0")
                await page.locator("#processBlurY").fill("580")
                await page.locator("#processBlurWidth").fill("1280")
                await page.locator("#processBlurHeight").fill("110")

                await page.locator("#processInspectorTabPresets").click()
                await page.locator("#processPresetName").fill("Region Keep Preset")
                await page.locator("#saveProcessPreset").click()
                await expect(page.locator("#processPresetSelect")).to_have_value("Region Keep Preset")
                await expect(page.locator("#processBlurPreset")).to_have_value("bottom")
                await expect(page.locator("#processBlurY")).to_have_value("580")
                await expect(page.locator("#processBlurHeight")).to_have_value("110")

                await page.locator("#processBlurY").fill("600")
                await page.locator("#updateProcessPreset").click()
                await expect(page.locator("#processBlurPreset")).to_have_value("bottom")
                await expect(page.locator("#processBlurY")).to_have_value("600")
                saved_presets = await page.evaluate("JSON.parse(localStorage.getItem('reup.process.presets.v2') || '{}')")
                assert saved_presets["Region Keep Preset"]["processBlurPreset"] == "bottom"
                assert saved_presets["Region Keep Preset"]["processBlurY"] == "600"

                # 8b. Reopening with autoRemember=false clears #processLogoFile & resets #processSrtLanguageMode / #processEraseMode
                await page.locator("#processAutoRememberConfig").uncheck()
                await page.locator("#processInspectorTabOcr").click()
                await page.locator("#processSrtLanguageMode").select_option("source")
                await page.locator("#processInspectorTabVideo").click()
                await page.locator("#processEraseMode").select_option("inpaint")
                logo_panel = page.locator(".process-more-disclosure .process-config-advanced").nth(3)
                if not await logo_panel.evaluate("el => el.open"):
                    await logo_panel.locator("> summary").click()
                await page.locator("#processLogoMode").select_option("custom")
                await page.locator("#processLogoFile").set_input_files({
                    "name": "brand.png",
                    "mimeType": "image/png",
                    "buffer": b"\x89PNG\r\n\x1a\n",
                })
                assert await page.locator("#processLogoFile").evaluate("el => el.files.length") == 1

                await page.locator("#cancelProcessConfig").click()
                await expect(page.locator("#processConfigDialog")).not_to_be_visible()
                await page.evaluate("openConfig({ video_id: 'vid_fresh' }, 'voiceover')")
                await page.wait_for_function("document.getElementById('processConfigDialog')?.dataset.previewState === 'ready'")

                assert await page.locator("#processLogoFile").evaluate("el => el.files.length === 0 && el.value === ''")
                await expect(page.locator("#processSrtLanguageMode")).to_have_value("bilingual")
                await expect(page.locator("#processEraseMode")).to_have_value("blur")

                # 8c. #resetProcessConfig clears character roster & style template selection/hint
                await page.locator("#processInspectorTabAudio").click()
                await page.locator("#processAnalyzeCharactersBtn").click()
                await expect(page.locator("#processCharacterRosterList")).to_be_visible()
                await expect(page.locator("#processCharacterRosterStatus")).to_contain_text("Đã nhận diện")

                await page.locator("#processInspectorTabPresets").click()
                await page.locator("#processStyleTemplateSelect").select_option("builtin_bilingual_cinema")
                await expect(page.locator("#processStyleTemplateHint")).to_contain_text("Đã áp dụng")

                await page.locator("#resetProcessConfig").click()
                await expect(page.locator("#processCharacterRosterList")).to_be_hidden()
                assert await page.locator("#processCharacterRosterList .process-character-roster-row").count() == 0
                await expect(page.locator("#processCharacterRosterStatus")).not_to_contain_text("Đã nhận diện")
                await expect(page.locator("#processStyleTemplateSelect")).to_have_value("")
                await expect(page.locator("#applyProcessStyleTemplate")).to_be_hidden()
                await expect(page.locator("#processStyleTemplateHint")).not_to_contain_text("Đã áp dụng")
                checks.append("Gate 2 Regressions: preset blur preservation, autoRemember=false reopen reset, and #resetProcessConfig roster/template cleanup verified")

                assert not page_errors, f"Uncaught pageerror(s): {page_errors}"
                assert not console_errors, f"Console error(s): {console_errors}"
                assert not http_404s, f"404 response(s): {http_404s}"
                await browser.close()
        finally:
            server.shutdown()

    print(json.dumps({"passed": len(checks), "checks": checks}, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    asyncio.run(run())
