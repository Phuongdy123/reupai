// Loaded only when the user opens video processing settings.
import { TARGET_LANGUAGE_OPTIONS, renderInstalledTargetLanguageOptionsHtml, renderVoiceOptionsHtml } from '../lib/tts-voices.js';
import { copyrightIconSvg } from '../lib/copyright-checker.js';

function renderTargetLanguageOptionsHtml() {
    return TARGET_LANGUAGE_OPTIONS.map(
        (lang) => `<option value="${lang.value}">${lang.label}</option>`,
    ).join('\n');
}

export function createProcessConfigDialog({ document, uiIcon }) {
    let dialog = document.getElementById('processConfigDialog');
    if (dialog) return dialog;

    dialog = document.createElement('dialog');
    dialog.id = 'processConfigDialog';
    dialog.setAttribute('aria-labelledby', 'processConfigTitle');
    dialog.innerHTML = `
        <form method="dialog" class="process-config-dialog">
            <div class="process-config-head">
                <button type="button" class="btn secondary process-config-back" id="closeProcessConfig">${uiIcon('undo', 16)} Quay lại</button>
                <div class="process-config-heading">
                    <h3 id="processConfigTitle">Thiết lập video</h3>
                    <p><span id="processConfigMode">Vietsub</span> · Kiểm tra và bắt đầu khi bạn sẵn sàng</p>
                </div>
                <div class="process-flow-switch" role="group" aria-label="Chế độ xử lý">
                    <button type="button" class="btn secondary process-tour-toggle-btn" id="processTourToggleBtn" title="Xem hướng dẫn nhanh cho phiên mới">? Hướng dẫn</button>
                    <button type="button" class="btn secondary" id="processFlowWizardBtn">Từng bước (5 bước)</button>
                    <button type="button" class="btn primary" id="processFlowQuickBtn">Xử lý nhanh</button>
                </div>
            </div>

            <div class="process-onboarding-guide" id="processTourGuide" hidden>
                <div class="process-tour-head">
                    <div class="process-tour-title-row">
                        <strong>Hướng dẫn nhanh</strong>
                        <span>Nhấn từng bước để chỉ đúng nút hoặc cho AI cài sẵn.</span>
                    </div>
                    <div class="process-tour-actions">
                        <button type="button" class="btn primary process-tour-auto-btn" id="processTourAutoBtn">⚡ AI tự chỉnh</button>
                        <button type="button" class="btn secondary process-tour-done-btn" id="processTourDoneBtn">✕ Ẩn</button>
                    </div>
                </div>
                <div class="process-tour-steps">
                    <button type="button" class="process-tour-step" data-tour-target="#processDownloadSource"><b>1. Xem trước</b><span>Bấm <em>Tải video xem trước</em></span></button>
                    <button type="button" class="process-tour-step" data-tour-target="#processAutoBlurPreview,#toggleProcessPicker,#processAutoBrandBlur" data-tour-tab="video"><b>2. Xóa chữ / Logo</b><span><em>AI dò vùng mờ</em> hoặc kéo chọn</span></button>
                    <button type="button" class="process-tour-step" data-tour-target="#processSummaryVoice,#processSummaryVoicePreviewBtn,#processInspectorTabAudio" data-tour-tab="audio"><b>3. Giọng &amp; Âm</b><span>Chọn giọng + nghe thử / nhạc nền</span></button>
                    <button type="button" class="process-tour-step" data-tour-target="#processFlowWizardBtn,#processFlowQuickBtn,#runProcessConfig"><b>4. Chạy xử lý</b><span>Kiểm tra rồi bấm <em>Bắt đầu xử lý</em></span></button>
                </div>
            </div>

            <div class="process-wizard-bar" id="processWizardBar" hidden>
                <nav class="process-wizard-steps" aria-label="Quy trình 5 bước">
                    <button type="button" class="process-wizard-step is-active" data-wizard-step="1"><b>1</b><span>Tải video</span></button>
                    <button type="button" class="process-wizard-step" data-wizard-step="2"><b>2</b><span>Vùng mờ &amp; Giọng đọc</span></button>
                    <button type="button" class="process-wizard-step" data-wizard-step="3"><b>3</b><span>Âm lượng &amp; Nhạc nền</span></button>
                    <button type="button" class="process-wizard-step" data-wizard-step="4"><b>4</b><span>Xem lại thay đổi</span></button>
                    <button type="button" class="process-wizard-step" data-wizard-step="5"><b>5</b><span>Xuất video</span></button>
                </nav>
                <div class="process-wizard-guide" id="processWizardGuide">
                    <strong id="processWizardGuideTitle">Bước 1: Tải video nguồn</strong>
                    <p id="processWizardGuideText">Bấm “Tải video để xem trước” nếu bạn muốn kiểm tra khung hình, chọn vùng mờ chính xác, hoặc bấm Tiếp tục để sang Bước 2.</p>
                </div>
                <div class="process-wizard-review" id="processWizardReview" hidden></div>
            </div>

            <div class="process-config-body">
            <div class="process-editor-main">
            <div class="process-config-showcase" id="processConfigShowcase">
            <div class="process-stage-topbar" id="processStageTopbar">
                <span class="process-stage-metric-badge" id="processStageMetricBadge">Xem trước video &amp; Logo</span>
                <button type="button" class="btn secondary process-expand-stage-btn" id="processExpandStageBtn" title="Phóng to khung video theo kích thước thực tế để chỉnh Logo và vùng mờ chính xác">
                    ${uiIcon('expand', 14)}<span>Phóng to chỉnh kích thước thật</span>
                </button>
            </div>
            <div class="process-config-preview" id="processConfigPreviewWrap">
                <img id="processConfigPoster" class="process-preview-poster" alt="" hidden>
                <div class="process-preview-stage" id="processPreviewStage">
                    <video id="processConfigPreview" crossorigin="anonymous" controls preload="metadata"></video>
                    <canvas id="processPreviewCanvas"></canvas>
                    <div id="processBlurPreviewOverlay" class="process-blur-preview-overlay" hidden aria-hidden="true"></div>
                    <div id="processStageLogoOverlay" class="process-stage-logo-overlay" data-shape="rect" hidden>
                        <img id="processStageLogoImg" alt="" draggable="false" hidden>
                        <span id="processStageLogoTextPreview" class="process-stage-logo-text" hidden></span>
                        <span id="processStageLogoDims" class="process-stage-logo-dims"></span>
                        <span id="processStageLogoHandle" class="process-stage-logo-handle" title="Kéo để đổi kích thước logo (giữ đúng tỷ lệ)" aria-hidden="true"></span>
                    </div>
                </div>
                <div id="processConfigPreviewEmpty">
                    <span class="process-empty-icon" aria-hidden="true">${uiIcon('play', 22)}</span>
                    <strong>Xem trước video</strong>
                    <p>Tải bản gốc để kiểm tra vùng mờ và vị trí logo.</p>
                </div>
                <button type="button" class="btn secondary process-download-source" id="processDownloadSource">${uiIcon('download', 16)} Tải video để xem trước</button>
                <div id="processStageSubtitlePreview" class="process-stage-subtitle-preview" data-style="minimal" hidden aria-hidden="true"><span class="process-sub-render-text" id="processStageSubtitleText"></span></div>
                <div id="processStageSecSubPreview" class="process-stage-sec-sub-preview" data-style="box" hidden aria-hidden="true"><span class="process-sub-render-text" id="processStageSecSubText">Chữ phụ / Chú thích (Không Voice)</span></div>
            </div>
            <div class="process-expanded-logo-bar" id="processExpandedLogoBar" hidden>
                <div class="process-expanded-logo-controls">
                    <label class="process-expanded-scale-label">
                        <span>Cỡ logo</span>
                        <input type="range" id="processQuickLogoScale" min="3" max="35" step="1" value="12">
                        <strong id="processQuickLogoScaleText">12%</strong>
                    </label>
                    <div class="process-expanded-corner-btns" role="group" aria-label="Đặt nhanh góc logo">
                        <button type="button" class="btn secondary" data-logo-corner="tl">Trên trái</button>
                        <button type="button" class="btn secondary" data-logo-corner="tr">Trên phải</button>
                        <button type="button" class="btn secondary" data-logo-corner="bl">Dưới trái</button>
                        <button type="button" class="btn secondary" data-logo-corner="br">Dưới phải</button>
                    </div>
                    <label class="process-expanded-rect-note">
                        <input type="checkbox" id="processQuickLogoKeepRect" checked>
                        <span>Giữ vuông/chữ nhật (không cắt tròn)</span>
                    </label>
                </div>
                <button type="button" class="btn primary process-collapse-stage-btn" id="processCollapseStageBtn">Xong · Thu nhỏ</button>
            </div>
            <div class="process-preview-tools">
                <div class="process-region-tabs" role="group" aria-label="Loại vùng chỉnh sửa">
                    <button type="button" class="btn secondary process-pick-btn active" data-pick-mode="sub" aria-pressed="true">${uiIcon('blur', 16)} Phụ đề</button>
                    <button type="button" class="btn secondary process-pick-btn" data-pick-mode="sub_novoice" aria-pressed="false" title="Khoanh vùng chữ bay / thoại phụ bất kỳ trên màn hình để dịch thành chữ (không lồng tiếng)">${uiIcon('captions', 15)} Chữ phụ (No Voice)</button>
                    <button type="button" class="btn secondary process-pick-btn" data-pick-mode="custom" aria-pressed="false">${uiIcon('blur', 16)} Vùng mờ</button>
                    <button type="button" class="btn secondary process-pick-btn" data-pick-mode="logo" aria-pressed="false">${uiIcon('sparkles', 16)} Logo</button>
                </div>
                <div class="process-region-actions">
                    <button type="button" class="btn secondary" id="processAutoBlurPreview" title="Tự tìm vùng phụ đề và xem thử dải mờ trong 8 giây">${uiIcon('sparkles', 16)} AI dò vùng mờ <span class="process-tool-duration">8 giây</span></button>
                    <button type="button" class="btn secondary" id="toggleProcessPicker" aria-pressed="false">${uiIcon('pointer', 16)} Kéo chọn vùng</button>
                </div>
                <small id="processPickerHint">Tải video để sử dụng công cụ chỉnh vùng.</small>
                <small id="processAutoBlurStatus" role="status"></small>
            </div>
            <div class="process-showcase-subbar" id="processShowcaseSubBar">
                <div class="process-showcase-subbar-row">
                    <span class="process-showcase-subbar-label">${uiIcon('captions', 13)} Phụ đề chính</span>
                    <div class="process-showcase-subbar-control">
                        <div class="process-sub-style-chips" id="processShowcaseStyleChips" role="group" aria-label="Chọn kiểu phụ đề chính xem trên video">
                            <button type="button" class="is-active" data-sub-style="minimal">Minimal</button>
                            <button type="button" data-sub-style="bold">Bold</button>
                            <button type="button" data-sub-style="cinema">Cinema</button>
                            <button type="button" data-sub-style="neon">Neon</button>
                            <button type="button" data-sub-style="box">Box</button>
                        </div>
                        <button type="button" class="process-showcase-sub-toggle" id="processToggleStageSubBtn" aria-pressed="false" title="Bật/tắt xem thử phụ đề chính trên video">Xem sub</button>
                    </div>
                </div>
                <div class="process-showcase-subbar-row">
                    <span class="process-showcase-subbar-label">${uiIcon('blur', 13)} Xóa chữ gốc</span>
                    <div class="process-showcase-subbar-control">
                        <div class="process-sub-style-chips" id="processShowcaseEraseChips" role="group" aria-label="Chọn kiểu xóa chữ hoặc logo gốc">
                            <button type="button" class="is-active" data-erase-mode="blur">Boxblur</button>
                            <button type="button" data-erase-mode="delogo">Delogo</button>
                            <button type="button" data-erase-mode="inpaint">AI Inpaint</button>
                        </div>
                        <button type="button" class="process-showcase-sub-toggle" id="processToggleStageSecSubBtn" aria-pressed="false" title="Bật/tắt xem thử chữ phụ (No Voice) trên video">Xem chữ phụ</button>
                    </div>
                </div>
                <details class="process-showcase-sec-details">
                    <summary><span>${uiIcon('captions', 12)} Tùy chỉnh Chữ phụ (No Voice) &amp; câu mẫu</span></summary>
                    <div class="process-showcase-sec-body">
                        <div class="process-sub-style-chips" id="processShowcaseSecStyleChips" role="group" aria-label="Chọn kiểu chữ phụ không lồng tiếng">
                            <button type="button" data-sec-sub-style="minimal">Minimal</button>
                            <button type="button" data-sec-sub-style="bold">Bold</button>
                            <button type="button" data-sec-sub-style="cinema">Cinema</button>
                            <button type="button" data-sec-sub-style="neon">Neon</button>
                            <button type="button" class="is-active" data-sec-sub-style="box">Box</button>
                        </div>
                        <div class="process-sub-sample-pills" id="processShowcaseSampleChips" role="group" aria-label="Xem thử từng câu mẫu"></div>
                    </div>
                </details>
            </div>

            <aside class="process-video-info" aria-label="Thông tin video">
                <h4>${uiIcon('video', 18)} Thông tin video</h4>
                <dl>
                    <div class="process-video-title-row"><dt>Video nguồn</dt><dd id="processConfigVideoTitle"></dd></div>
                    <div><dt>Thời lượng</dt><dd id="processConfigDuration">Chưa rõ</dd></div>
                    <div><dt>Độ phân giải</dt><dd id="processConfigResolution">Chưa rõ</dd></div>
                    <div><dt>Tỷ lệ khung hình</dt><dd id="processConfigRatio">Chưa rõ</dd></div>
                    <div class="process-video-status-row"><dt>Trạng thái</dt><dd id="processConfigStatus">Đang kiểm tra</dd></div>
                </dl>
            </aside>

            <section class="process-copyright-card" id="processCopyrightCard" aria-label="Kiểm tra bản quyền Video và Nhạc YouTube">
                <div class="process-copyright-head">
                    <div class="process-copyright-title-wrap">
                        <span class="process-copyright-icon-box">${copyrightIconSvg('shield', 15)}</span>
                        <strong>Tra bản quyền Video &amp; Nhạc YouTube</strong>
                        <span class="process-copyright-badge" id="processCopyrightBadge"><i class="cr-status-dot"></i><span>Đang đánh giá…</span></span>
                    </div>
                    <div class="process-copyright-actions">
                        <button type="button" class="btn secondary process-copyright-scan-btn" id="processCopyrightScanBtn" title="Phân tích chuyên sâu cả Nhạc nền & Hình ảnh/Logo video miễn phí bằng AI">
                            ${copyrightIconSvg('scan', 14)}<span>Quét sâu Nhạc &amp; Hình (AI)</span>
                        </button>
                        <button type="button" class="btn secondary process-copyright-fix-btn" id="processCopyrightFixBtn" hidden title="Tự động hạ âm gốc xuống 5%, bật lồng tiếng AI, xóa logo & Anti-Reuse để né Content ID">
                            ${copyrightIconSvg('bolt', 14)}<span>Áp dụng Né Bản Quyền</span>
                        </button>
                        <button type="button" class="btn secondary" id="processShortsQuickBtn" title="Chuyển nhanh sang khung dọc 9:16, chữ Creator Bold, xóa sub không mờ & Anti-Reuse">
                            <span>Preset Shorts 9:16</span>
                        </button>
                    </div>
                </div>
                <div class="process-copyright-metrics">
                    <span class="process-copyright-pill" id="processCopyrightMusicPill">${copyrightIconSvg('music', 13)}<span>Nhạc: Đang kiểm tra</span></span>
                    <span class="process-copyright-pill" id="processCopyrightVisualPill">${copyrightIconSvg('film', 13)}<span>Hình ảnh: Đang kiểm tra</span></span>
                    <span class="process-copyright-music-note" id="processCopyrightMusicNote"></span>
                </div>
                <ul class="process-copyright-warnings" id="processCopyrightWarnings"></ul>
            </section>
            </div>


<details class="process-disclosure process-ai-disclosure"><summary><strong>Nhờ AI gợi ý &amp; Làm mờ mẫu</strong><span>Phân tích ảnh mẫu hoặc mô tả để tự khoanh vùng mờ &amp; cấu hình</span></summary>
            <section class="process-ai-suggest" aria-label="Trợ lý AI thiết lập video và làm mờ mẫu">
                <div class="process-section-heading"><strong>Gợi ý bằng AI &amp; Làm mờ mẫu</strong><small>Đính kèm ảnh mẫu, chụp khung hình hoặc mô tả vùng cần che/xóa để AI tự tính tọa độ</small></div>
                <div class="process-ai-quick-chips" role="group" aria-label="Mẫu yêu cầu làm mờ nhanh">
                    <button type="button" data-ai-blur-preset="Phân tích ảnh và khoanh vùng làm mờ phụ đề gốc phía dưới bằng Delogo.">Mờ sub dưới (Delogo)</button>
                    <button type="button" data-ai-blur-preset="Phân tích ảnh và xóa logo/ID góc trên + bật tự động che watermark.">Che logo góc trên</button>
                    <button type="button" data-ai-blur-preset="Xóa sạch phụ đề dưới và logo góc bằng AI Inpaint, giữ nền đẹp.">Xóa sub + logo AI</button>
                    <button type="button" data-ai-blur-preset="Khoanh vùng làm mờ dòng chữ bay ở giữa màn hình.">Che chữ giữa khung</button>
                </div>
                <label for="processAiPrompt" class="process-ai-label">Bạn muốn AI làm mờ vùng nào hoặc xử lý video thế nào?</label>
                <textarea id="processAiPrompt" rows="2" maxlength="2000" placeholder="Ví dụ: Che phụ đề Trung ở dưới bằng Delogo và làm mờ logo góc trên bên phải như ảnh mẫu…"></textarea>
                <div class="process-ai-sample-preview" id="processAiSamplePreviewWrap" hidden>
                    <div class="process-ai-sample-stage">
                        <img id="processAiSamplePreviewImg" alt="Ảnh mẫu phân tích làm mờ">
                        <div class="process-ai-sample-boxes" id="processAiSampleBoxes"></div>
                    </div>
                    <small id="processAiSampleCaption">Ảnh mẫu sẵn sàng — bấm “Phân tích làm mờ mẫu” để AI tự định vị vùng che.</small>
                </div>
                <div class="process-ai-tools">
                    <label class="btn secondary process-ai-attach">Đính kèm ảnh mẫu<input id="processAiImage" type="file" accept="image/png,image/jpeg,image/webp"></label>
                    <button type="button" class="btn secondary" id="processAiFrame">Chụp khung hình</button>
                    <span id="processAiImageName"></span>
                    <button type="button" class="btn secondary process-ai-blur-btn" id="processAiAnalyzeBlur">Phân tích làm mờ mẫu</button>
                    <button type="button" class="btn primary" id="processAiGenerate">Gợi ý cấu hình</button>
                </div>
                <div class="process-ai-result" id="processAiResult" role="status" hidden>
                    <p id="processAiAnswer"></p>
                    <ul id="processAiSettings"></ul>
                    <button type="button" class="btn primary" id="processAiApply" hidden>Áp dụng vùng mờ &amp; cấu hình</button>
                </div>
                <small>Mô tả và ảnh được gửi đến Google Gemini bằng project của bạn. Gợi ý không tự chạy video; hãy kiểm tra thông số trước khi xử lý.</small>
            </section>

</details>
            <details class="process-disclosure process-more-disclosure"><summary><strong>Tùy chọn nâng cao</strong><span>Nhạc nền, vùng mờ và logo</span></summary>
            <div class="process-advanced-shell">
            <details class="process-config-advanced">
                <summary><strong>Vùng mờ sub</strong><small>Thiết lập vùng mờ cho phụ đề cũ</small></summary>
                <p>Vùng này dùng để làm mờ phụ đề gốc. Tọa độ tính theo pixel của video.</p>
                <label class="process-check-option">
                    <input id="processSourceNoSub" type="checkbox">
                    <span>Video gốc không có chữ phụ đề</span>
                    <small>Bỏ qua quét chữ và vùng mờ tự động. Vẫn nhận diện lời thoại, dịch và tạo Voice/Vietsub.</small>
                </label>
                <div class="process-blur-grid">
                    <label>Vị trí gợi ý vùng mờ
                        <select id="processBlurPreset">
                            <option value="">Tự động</option>
                            <option value="top">Trên cùng</option>
                            <option value="bottom">Dưới cùng</option>
                            <option value="center">Chính giữa</option>
                        </select>
                    </label>
                    <label>X <input id="processBlurX" type="number" min="0" placeholder="Tự động"></label>
                    <label>Y <input id="processBlurY" type="number" min="0" placeholder="Tự động"></label>
                    <label>Rộng <input id="processBlurWidth" type="number" min="0" placeholder="Tự động"></label>
                    <label>Cao <input id="processBlurHeight" type="number" min="0" placeholder="Tự động"></label>
                </div>
                <button type="button" class="btn secondary process-section-save" id="saveSubSelection">${uiIcon('save', 16)} Lưu vùng mờ sub</button>
            </details>

            <details class="process-config-advanced">
                <summary><strong>Vùng mờ tùy chỉnh</strong><small>Tạo vùng mờ bất kỳ trên video</small></summary>
                <p>Vùng này chỉ làm mờ, không chèn phụ đề. Kéo chọn vùng rồi đặt khoảng thời gian.</p>
                <div class="process-blur-grid">
                    <label>X <input id="processCustomBlurX" type="number" min="0" placeholder="Tự động"></label>
                    <label>Y <input id="processCustomBlurY" type="number" min="0" placeholder="Tự động"></label>
                    <label>Rộng <input id="processCustomBlurWidth" type="number" min="0" placeholder="Tự động"></label>
                    <label>Cao <input id="processCustomBlurHeight" type="number" min="0" placeholder="Tự động"></label>
                </div>
                <div class="process-interval-head">
                    <strong>Khoảng thời gian mờ</strong>
                    <button type="button" class="btn secondary" id="addBlurInterval">${uiIcon('plus', 16)} Thêm khoảng</button>
                </div>
                <div id="blurIntervals" class="blur-intervals"></div>
                <small>Ví dụ: 1–12 giây và 14–26 giây.</small>
                <button type="button" class="btn secondary process-section-save" id="saveCustomSelection">${uiIcon('save', 16)} Lưu vùng mờ tùy chỉnh</button>
            </details>

            <details class="process-config-advanced" id="processSecondarySubPanel">
                <summary><strong>Vùng dịch chữ phụ (Không lồng tiếng)</strong><small>Chữ bay / chú thích vị trí bất kỳ — chỉ dịch chữ, không đọc Voice</small></summary>
                <p>Dùng cho video có thoại phụ/chữ bay ở góc trên, bảng hiệu hoặc chú thích nhân vật. Có thể bấm <strong>AI dò vùng</strong> hoặc chọn tab <strong>Chữ phụ (No Voice)</strong> để kéo vùng.</p>
                <div class="process-interval-head" style="margin-bottom:8px;">
                    <button type="button" class="btn secondary" id="processAutoSecondarySubBtn">${uiIcon('sparkles', 15)} AI dò vùng chữ phụ</button>
                    <button type="button" class="btn secondary" id="processScanSecondarySubBtn">${uiIcon('captions', 15)} Quét &amp; dịch thử</button>
                    <button type="button" class="btn secondary" id="processClearSecondarySubBtn">Xóa vùng</button>
                </div>
                <div class="process-blur-grid">
                    <label>X <input id="processSecondarySubX" type="number" min="0" placeholder="Trống"></label>
                    <label>Y <input id="processSecondarySubY" type="number" min="0" placeholder="Trống"></label>
                    <label>Rộng <input id="processSecondarySubWidth" type="number" min="0" placeholder="Trống"></label>
                    <label>Cao <input id="processSecondarySubHeight" type="number" min="0" placeholder="Trống"></label>
                </div>
                <div class="process-blur-grid" style="margin-top:8px;grid-template-columns:repeat(2,minmax(0,1fr));">
                    <label>Kiểu chữ phụ
                        <select id="processSecondarySubStyle">
                            <option value="box">Simple Box (Nền hộp tối)</option>
                            <option value="minimal">Minimal Clean</option>
                            <option value="bold">Creator Bold</option>
                            <option value="cinema">Cinema</option>
                            <option value="neon">Neon Pop</option>
                        </select>
                    </label>
                    <label>Cỡ chữ phụ
                        <select id="processSecondarySubFontSize">
                            <option value="">Tự động</option>
                            <option value="20">20 px</option>
                            <option value="24">24 px</option>
                            <option value="28">28 px</option>
                            <option value="32">32 px</option>
                        </select>
                    </label>
                </div>
                <label class="process-check-option" style="margin-top:8px;">
                    <input id="processSecondarySubBlur" type="checkbox" checked>
                    <span>Làm mờ chữ gốc trong vùng trước khi chèn chữ dịch</span>
                </label>
                <small id="processSecondarySubStatus" role="status"></small>
                <div id="processSecondarySubPreviewList" class="process-secondary-sub-list" hidden></div>
            </details>

            <details class="process-config-advanced">
                <summary><strong>Logo, nhãn lên video</strong><small>Chèn logo chữ nhật/tròn hoặc tên kênh</small></summary>
                <label>Kiểu logo
                    <select id="processLogoMode">
                        <option value="none">Không chèn logo</option>
                        <option value="default">Logo mặc định</option>
                        <option value="custom">Logo ảnh (Chữ nhật / Vuông / PNG)</option>
                        <option value="text">Chèn chữ thay logo</option>
                    </select>
                </label>
                <label id="processLogoShapeField">Hình dáng logo
                    <select id="processLogoShape">
                        <option value="rect">Giữ nguyên khung (Vuông / Chữ nhật · Không cắt tròn)</option>
                        <option value="circle">Cắt hình tròn</option>
                    </select>
                </label>
                <label id="processLogoPathField">Đường dẫn logo mới
                    <input id="processLogoPath" placeholder="D:\\logo.png hoặc đường dẫn file logo">
                </label>
                <label id="processLogoFileField">Chọn tệp logo trên máy
                    <input id="processLogoFile" type="file" accept="image/png,image/jpeg,image/webp,image/svg+xml">
                </label>
                <div id="processLogoInlinePreview" class="process-logo-inline-preview" hidden>
                    <img id="processLogoThumbImg" alt="Logo xem trước">
                    <div>
                        <small id="processLogoSavedBadge"></small>
                        <small>Mẹo: Kéo trực tiếp logo trên khung hình video hoặc chọn tab Logo → Kéo chọn vùng.</small>
                    </div>
                </div>
                <label id="processLogoTextField">Nội dung chữ
                    <input id="processLogoText" placeholder="Tên kênh / thương hiệu">
                </label>
                <div class="process-blur-grid process-logo-grid">
                    <label>Rộng (px) <input id="processLogoWidth" type="number" min="1" max="4000" placeholder="Tự động"></label>
                    <label>Cao (px) <input id="processLogoHeight" type="number" min="1" max="4000" placeholder="Tự động"></label>
                    <label>Cỡ (px) <input id="processLogoSize" type="number" min="1" max="4000" placeholder="Mặc định"></label>
                    <label>Vị trí X <input id="processLogoX" type="number" min="0" placeholder="Mặc định"></label>
                    <label>Vị trí Y <input id="processLogoY" type="number" min="0" placeholder="Mặc định"></label>
                </div>
                <button type="button" class="btn secondary process-section-save" id="saveLogoSelection">${uiIcon('save', 16)} Lưu lựa chọn logo</button>
            </details>
            </div>

            </details>
            </div>
            <aside class="process-settings-sidebar" aria-label="Thiết lập đầu ra">
                <nav class="process-inspector-rail" role="tablist" aria-label="Nhóm thiết lập video" aria-orientation="vertical">
                    <button type="button" class="process-inspector-tab active" id="processInspectorTabVideo" role="tab" data-inspector-tab="video" aria-controls="processInspectorVideo" aria-selected="true" tabindex="0"><span class="process-inspector-tab-icon">${uiIcon('video', 18)}</span><span>Video</span></button>
                    <button type="button" class="process-inspector-tab" id="processInspectorTabSubtitles" role="tab" data-inspector-tab="subtitles" aria-controls="processInspectorSubtitles" aria-selected="false" tabindex="-1"><span class="process-inspector-tab-icon">${uiIcon('captions', 18)}</span><span>Phụ đề</span></button>
                    <button type="button" class="process-inspector-tab" id="processInspectorTabOcr" role="tab" data-inspector-tab="ocr" aria-controls="processInspectorOcr" aria-selected="false" tabindex="-1"><span class="process-inspector-tab-icon">${uiIcon('captions', 18)}</span><span>SRT</span></button>
                    <button type="button" class="process-inspector-tab" id="processInspectorTabAudio" role="tab" data-inspector-tab="audio" aria-controls="processInspectorAudio" aria-selected="false" tabindex="-1"><span class="process-inspector-tab-icon">${uiIcon('voice', 18)}</span><span>Âm thanh</span></button>
                    <button type="button" class="process-inspector-tab" id="processInspectorTabPresets" role="tab" data-inspector-tab="presets" aria-controls="processInspectorPresets" aria-selected="false" tabindex="-1"><span class="process-inspector-tab-icon">${uiIcon('save', 18)}</span><span>Cấu hình</span></button>
                    <button type="button" class="process-inspector-tab" id="processInspectorTabAdvanced" role="tab" data-inspector-tab="advanced" aria-controls="processInspectorAdvanced" aria-selected="false" tabindex="-1"><span class="process-inspector-tab-icon">${uiIcon('sparkles', 18)}</span><span>Nâng cao</span></button>
                </nav>
                <div class="process-inspector-content">
                <div class="process-inspector-heading"><span class="process-inspector-dot" aria-hidden="true"></span>Thiết lập đầu ra</div>
            <div class="process-settings-layout">
            <section class="process-settings-card process-inspector-panel process-video-settings-panel" id="processInspectorVideo" data-inspector-panel="video" role="tabpanel" aria-labelledby="processInspectorTabVideo" tabindex="0">
                <div class="process-section-heading"><span class="process-panel-icon" aria-hidden="true">${uiIcon('video', 18)}</span><strong>Thiết lập video</strong><small>Khung hình, hiệu năng GPU và làm sạch chữ AI</small></div>
                <div class="process-group-stack">
                <div class="process-group-box">
                    <div class="process-group-box-title">Khung hình &amp; chế độ xuất</div>
                    <div class="process-config-grid">
                        <label>Thời lượng xem trước
                            <select id="processPreviewSeconds">
                                <option value="">Toàn bộ video</option>
                                <option value="10">10 giây đầu</option>
                                <option value="30">30 giây đầu</option>
                                <option value="60">60 giây đầu</option>
                            </select>
                        </label>
                        <label>Tỷ lệ video đầu ra
                            <select id="processAspectRatio">
                                <option value="">Giữ tỷ lệ gốc</option>
                                <option value="shorts">YouTube Shorts · 9:16</option>
                                <option value="youtube">YouTube ngang · 16:9</option>
                                <option value="facebook">Facebook · 4:5</option>
                                <option value="tiktok">TikTok · 9:16</option>
                            </select>
                        </label>
                        <label style="grid-column:1 / -1;">
                            Chế độ xóa chữ/logo gốc (Song song)
                            <select id="processEraseMode">
                                <option value="blur">Làm mờ gốc (Boxblur — mặc định)</option>
                                <option value="delogo">Xóa nội suy viền (Delogo — không làm mờ)</option>
                                <option value="inpaint">Xóa sạch thông minh (Text-Aware Inpaint)</option>
                            </select>
                        </label>
                    </div>
                </div>
                <div class="process-group-box">
                    <div class="process-group-box-title">Tự động &amp; tăng tốc phần cứng</div>
                    <div class="process-config-grid">
                        <label class="process-check-option">
                            <input id="processAutoBrandBlur" type="checkbox">
                            <span>Tự động xóa/làm mờ watermark</span>
                            <small>Che ID hoặc chữ ở góc trên video.</small>
                        </label>
                        <div class="process-boost-slider-card" id="processBoostSliderCard" style="grid-column:1 / -1;">
                            <input id="processBoostGpu" type="checkbox" hidden>
                            <div class="process-boost-slider-head" id="processBoostSliderHead" role="button" tabindex="0" aria-expanded="false" aria-controls="processBoostSliderDrawer" title="Di chuột hoặc bấm để chỉnh tốc độ tăng tốc GPU 0–100%">
                                <div class="process-boost-slider-title">
                                    <strong>Boost GPU</strong>
                                    <span class="process-boost-tier-badge" id="processBoostGpuTier" data-tone="balanced">Nhanh &amp; Chuẩn</span>
                                </div>
                                <div class="process-boost-head-right">
                                    <output class="process-boost-percent" id="processBoostGpuOutput" for="processBoostGpuLevel">50%</output>
                                    <span class="process-boost-chevron" aria-hidden="true">▾</span>
                                </div>
                            </div>
                            <div class="process-boost-slider-drawer" id="processBoostSliderDrawer">
                                <div class="process-boost-slider-drawer-inner">
                                    <input id="processBoostGpuLevel" class="process-boost-range" type="range" min="0" max="100" step="5" value="50" aria-label="Tốc độ tăng tốc GPU từ 0 đến 100 phần trăm">
                                    <div class="process-boost-presets" role="group" aria-label="Chọn nhanh mức tăng tốc GPU">
                                        <button type="button" data-boost-level="0">0% Ổn định</button>
                                        <button type="button" data-boost-level="50" class="is-active">50% Mặc định</button>
                                        <button type="button" data-boost-level="75">75% Nhanh</button>
                                        <button type="button" data-boost-level="100">100% Tối đa</button>
                                    </div>
                                    <small id="processBoostGpuHint">Mặc định khuyên dùng: nhanh rõ rệt với CUDA/NVENC mà vẫn sạch &amp; chuẩn từng nét.</small>
                                    <div class="process-boost-telemetry" id="processBoostTelemetry" hidden></div>
                                </div>
                            </div>
                        </div>
                    </div>
                </div>
                <div class="process-group-box process-ai-clean-card" id="processAiCleanCard">
                    <div class="process-group-box-title">Làm sạch AI toàn video · Có Checkpoint</div>
                    <div class="process-section-heading"><strong>Lọc video nhiều sub &amp; vùng mờ</strong><small>Quét và tái tạo nền sạch toàn video bằng AI trước khi chèn phụ đề mới</small></div>
                    <div class="process-config-grid">
                        <label>Kiểu làm sạch
                            <select id="processCleanVideoMode">
                                <option value="inpaint">Xóa sạch AI (tái tạo nền)</option>
                                <option value="delogo">Xóa không mờ (Delogo)</option>
                                <option value="blur">Làm mờ (Boxblur)</option>
                            </select>
                        </label>
                        <label>Phạm vi
                            <select id="processCleanVideoScope">
                                <option value="all">Toàn bộ chữ + watermark + logo góc</option>
                                <option value="subtitles">Chỉ các dải sub / chữ bay (giữ logo góc)</option>
                            </select>
                        </label>
                        <label id="processCleanVideoModelWrap" style="grid-column:1 / -1;">Công nghệ tái tạo nền AI
                            <select id="processCleanVideoModel">
                                <option value="lama">LaMa AI HD (Mặc định · Siêu sạch — GPU CUDA)</option>
                                <option value="auto">Tự động tối ưu GPU (LaMa CUDA / MI-GAN DirectML)</option>
                                <option value="migan">MI-GAN Ultra-Clean GPU (28 MB · Cân bằng tốc độ)</option>
                                <option value="cloud_propainter">ProPainter Cloud API (Siêu nét cảnh chuyển động · Pro)</option>
                            </select>
                            <small>Giữ nguyên nền giữa các nét chữ (Stroke-Aware), phục hồi nền hai chiều &amp; tự lưu checkpoint mỗi 15 giây.</small>
                        </label>
                    </div>
                    <div class="process-interval-head">
                        <button type="button" class="btn primary" id="processCleanVideoBtn">${uiIcon('sparkles', 16)} Làm sạch tất cả bằng AI</button>
                        <button type="button" class="btn secondary" id="processCleanVideoDownloadBtn" hidden>${uiIcon('download', 15)} Tải video sạch (Không sub/dịch)</button>
                        <button type="button" class="btn secondary" id="processCleanVideoRestoreBtn" hidden>Khôi phục video gốc</button>
                    </div>
                    <div class="process-ai-clean-progress" id="processCleanVideoProgress" hidden><span id="processCleanVideoProgressFill"></span></div>
                    <small id="processCleanVideoStatus" role="status">Bấm “Tải video để xem trước” trước, sau đó bấm nút này để AI quét và xóa mọi vùng chữ trên toàn video.</small>
                </div>
                </div>
            </section>

            <section class="process-settings-card process-inspector-panel process-subtitles-settings-panel" id="processInspectorSubtitles" data-inspector-panel="subtitles" role="tabpanel" aria-labelledby="processInspectorTabSubtitles" tabindex="0" hidden>
                <div class="process-section-heading"><span class="process-panel-icon" aria-hidden="true">${uiIcon('captions', 18)}</span><strong>Phụ đề &amp; Ngôn ngữ</strong><small>Ngôn ngữ nguồn, đầu ra và kiểu chữ</small></div>
                <div class="process-config-grid">
                <label class="process-source-language-field">Ngôn ngữ nguồn để dịch
                    <select id="processSourceLanguage">
                        <option value="auto">Tự động nhận diện (khuyên dùng)</option>
                        <option value="zh">Tiếng Trung</option>
                        <option value="en">Tiếng Anh</option>
                        <option value="ja">Tiếng Nhật</option>
                        <option value="ko">Tiếng Hàn</option>
                        <option value="th">Tiếng Thái</option>
                        <option value="id">Tiếng Indonesia</option>
                        <option value="es">Tiếng Tây Ban Nha</option>
                        <option value="pt">Tiếng Bồ Đào Nha</option>
                        <option value="fr">Tiếng Pháp</option>
                        <option value="de">Tiếng Đức</option>
                        <option value="ru">Tiếng Nga</option>
                        <option value="it">Tiếng Ý</option>
                        <option value="hi">Tiếng Hindi</option>
                        <option value="ar">Tiếng Ả Rập</option>
                        <option value="tr">Tiếng Thổ Nhĩ Kỳ</option>
                        <option value="ms">Tiếng Mã Lai</option>
                        <option value="vi">Tiếng Việt</option>
                    </select>
                    <small>Để tự động nếu bạn chưa biết ngôn ngữ của video.</small>
                </label>
                <label class="process-source-language-field">Dịch sang ngôn ngữ (Phụ đề &amp; Lồng tiếng)
                    <select id="processTargetLanguage">
                        ${renderTargetLanguageOptionsHtml()}
                    </select>
                    <small>Mặc định là Tiếng Việt. Có thể chọn Tiếng Anh hoặc ngôn ngữ khác để tạo phụ đề &amp; lồng tiếng AI tương ứng.</small>
                </label>
                <label>Model dịch
                    <select id="processTranslationModel">
                        <option value="gemini-3.6-flash">Gemini 3.6 Flash · Khuyên dùng (Thông minh)</option>
                        <option value="gemini-3.5-flash">Gemini 3.5 Flash</option>
                        <option value="gemini-3.8-flash">Gemini 3.8 Flash</option>
                        <option value="gemini-3.1-pro-preview">Gemini 3.1 Pro · Chuẩn nhất (Tốn quota)</option>
                        <option value="gemini-3.1-flash-lite">Gemini 3.1 Flash Lite · Tiết kiệm</option>
                        <option value="gemini-3.5-flash-lite">Gemini 3.5 Flash Lite</option>
                        <option value="groq:llama-3.3-70b-versatile">Groq Llama 3.3 70B · Siêu nhanh (Miễn phí)</option>
                        <option value="groq:qwen/qwen3-32b">Groq Qwen 3 32B · Chuyên Trung–Việt (Miễn phí)</option>
                    </select>
                    <small>Ưu tiên Flash đầy đủ để dịch tự nhiên; quá tải sẽ tự chuyển dự phòng (hoặc Groq miễn phí nếu đã cài key).</small>
                </label>
                <label>Văn phong dịch
                    <select id="processTranslationTone">
                        <option value="faithful">Sát nghĩa chuẩn 100% · Không phóng tác (Mặc định)</option>
                        <option value="auto">Tự động theo nội dung video</option>
                        <option value="comedy">Hài hước · Meme · Đời thường (mày/tao, mì cay)</option>
                        <option value="drama">Tổng tài · Ngôn tình · Kịch tính</option>
                        <option value="xianxia">Tiên hiệp · Cổ trang · Hán Việt chuẩn</option>
                        <option value="review">Review phim · Thuyết minh mạch lạc</option>
                    </select>
                    <small>Mặc định dịch trung thực sát nghĩa gốc (không thêm bớt), giữ nhất quán xưng hô suốt cả video.</small>
                </label>
                <label>Cỡ chữ phụ đề
                    <select id="processFontSize" title="Tự động: cỡ chữ được điều chỉnh theo vùng phụ đề">
                        <option value="">Tự động</option>
                        <option value="24">24 px</option>
                        <option value="28">28 px</option>
                        <option value="32">32 px</option>
                        <option value="36">36 px</option>
                    </select>
                </label>
                <label class="process-subtitle-style-field">Phong cách phụ đề
                    <select id="processSubtitleStyle">
                        <option value="minimal">Minimal Clean</option>
                        <option value="bold">Creator Bold</option>
                        <option value="cinema">Cinema</option>
                        <option value="neon">Neon Pop</option>
                        <option value="box">Simple Box (Nền hộp màu)</option>
                    </select>
                </label>
                <label>Vị trí phụ đề dịch
                    <select id="processSubtitleYPct" title="Điều chỉnh độ cao đứng của phụ đề Việt độc lập với vùng mờ gốc">
                        <option value="">Tự động theo vùng mờ / video</option>
                        <option value="84">Dưới cùng (Sát đáy ~84%)</option>
                        <option value="76">Dưới vừa (~76%)</option>
                        <option value="50">Chính giữa (~50%)</option>
                        <option value="18">Trên cùng (~18%)</option>
                    </select>
                </label>
                <div class="process-sub-color-row" id="processSubtitleBoxColorWrap" hidden>
                    <span class="process-sub-color-label">Màu nền hộp sub:</span>
                    <input type="hidden" id="processSubtitleBoxColor" value="">
                    <button type="button" class="process-sub-color-chip is-active" data-box-color="#101010"><i style="background:#101010"></i>Đen</button>
                    <button type="button" class="process-sub-color-chip" data-box-color="#7c3aed"><i style="background:#7c3aed"></i>Tím</button>
                    <button type="button" class="process-sub-color-chip" data-box-color="#2563eb"><i style="background:#2563eb"></i>Xanh</button>
                    <button type="button" class="process-sub-color-chip" data-box-color="#dc2626"><i style="background:#dc2626"></i>Đỏ</button>
                    <button type="button" class="process-sub-color-chip" data-box-color="#db2777"><i style="background:#db2777"></i>Hồng</button>
                    <input type="color" class="process-sub-color-picker" id="processSubtitleBoxColorPicker" value="#7c3aed" title="Chọn màu nền tùy ý">
                </div>

                <div class="process-sub-preview-card" id="processSubtitleStylePreview">
                    <div class="process-sub-preview-head">
                        <div>
                            <strong id="processSubPreviewTitle">Minimal Clean</strong>
                            <small id="processSubPreviewDesc">Chữ trắng sáng, viền đen mảnh gọn gàng, dễ đọc mọi video.</small>
                        </div>
                    </div>
                    <div class="process-sub-style-chips" id="processSubStyleChips" role="group" aria-label="Chọn nhanh kiểu phụ đề">
                        <button type="button" class="is-active" data-sub-style="minimal">Minimal Clean</button>
                        <button type="button" data-sub-style="bold">Creator Bold</button>
                        <button type="button" data-sub-style="cinema">Cinema</button>
                        <button type="button" data-sub-style="neon">Neon Pop</button>
                        <button type="button" data-sub-style="box">Simple Box</button>
                    </div>
                    <div class="process-sub-preview-stage" id="processSubPreviewStage" data-style="minimal">
                        <span class="process-sub-preview-badge">Xem trước mẫu phụ đề</span>
                        <span class="process-sub-render-text" id="processSubPreviewText">Chào mừng bạn đến với kênh hôm nay!</span>
                    </div>
                    <div class="process-sub-sample-list" id="processSubSampleList" role="listbox" aria-label="Các câu mẫu xem trước"></div>
                </div>

                </div>
                <div class="process-subsection-title">Hiệu ứng Vietsub kiểu CapCut &amp; Song ngữ</div>
                <div class="process-config-grid">
                    <label>Hiệu ứng chữ Vietsub
                        <select id="processSubtitleAnimation">
                            <option value="none">Tĩnh (Mặc định)</option>
                            <option value="karaoke">Karaoke tô màu từng chữ (CapCut)</option>
                            <option value="pop">Nảy chữ nhẹ (Pop · TikTok/Shorts)</option>
                            <option value="fade">Hiện / ẩn mượt (Fade · Điện ảnh)</option>
                        </select>
                    </label>
                    <label>Màu chữ tô Karaoke / Từ khóa
                        <input id="processSubtitleHighlightColor" type="color" value="#facc15" style="height:36px;cursor:pointer;">
                    </label>
                    <label class="process-checkbox" style="grid-column:1 / -1;">
                        <input id="processSubtitleKeywordHighlight" type="checkbox">
                        <span><strong>Tự tô sáng từ khóa &amp; con số</strong> (tự động làm nổi bật số liệu, tên cao trào kiểu Review Phim)</span>
                    </label>
                    <label class="process-checkbox" style="grid-column:1 / -1;">
                        <input id="processBilingualBurnIn" type="checkbox">
                        <span><strong>Hiện phụ đề Song ngữ trực tiếp trên video</strong> (Việt to trên + chữ gốc cỡ nhỏ kèm theo)</span>
                    </label>
                </div>
            </section>
            <section class="process-settings-card process-inspector-panel process-ocr-settings-panel" id="processInspectorOcr" data-inspector-panel="ocr" role="tabpanel" aria-labelledby="processInspectorTabOcr" tabindex="0" hidden>
                <div class="process-section-heading"><span class="process-panel-icon" aria-hidden="true">${uiIcon('captions', 18)}</span><strong>SRT</strong><small>Đọc chữ, dịch và xuất phụ đề</small></div>
                <p class="process-recognition-hint">Mặc định AI tự nhận diện. Chỉ điều chỉnh các mục dưới đây khi bạn muốn chọn cách lấy phụ đề.</p>
                <div class="process-config-grid process-recognition-controls">
                <label class="process-source-language-field">Kết quả cần xuất
                    <select id="processOutputFormat">
                        <option value="video">Video kèm file SRT riêng</option>
                        <option value="srt">Chỉ file SRT · Không render video</option>
                    </select>
                    <small>File SRT được tải riêng trong Thành phẩm hoặc ngay trên thẻ video.</small>
                </label>

                <label class="process-source-language-field">Định dạng file SRT xuất ra
                    <select id="processSrtLanguageMode">
                        <option value="script">Tiếng Việt có chủ ngữ / nhân vật (Tôi: &quot;...&quot;)</option>
                        <option value="bilingual">Song ngữ (Trung / gốc + Tiếng Việt)</option>
                        <option value="bilingual_script">Song ngữ + Chủ ngữ / nhân vật</option>
                        <option value="vi">Chỉ Tiếng Việt (thuần thoại)</option>
                        <option value="source">Chỉ Tiếng Trung / gốc</option>
                    </select>
                    <small>Tự gắn chủ ngữ nhân vật cho lời thoại (giữ lời dẫn tự nhiên), hỗ trợ UTF-8 BOM mở chuẩn trên Notepad &amp; CapCut.</small>
                </label>

                <label class="process-source-language-field">Lấy phụ đề từ
                    <select id="processTranscriptSource">
                        <option value="audio">Lời thoại trong âm thanh (mặc định)</option>
                        <option value="video_subtitles">Chữ phụ đề trên hình</option>
                    </select>
                    <small>OCR đọc phụ đề có sẵn trong khung hình, dịch và lưu thêm tệp SRT.</small>
                </label>
                <div id="processOcrOptions" class="process-ocr-options" hidden>
                    <button type="button" class="process-secondary-button" id="processOcrPickRegion">Chọn vùng phụ đề trên video</button>
                    <label>Ngôn ngữ nhận diện OCR
                        <select id="processOcrLanguage">
                            <option value="auto">Đa ngôn ngữ · Trung + Latin</option>
                            <option value="zh">Tiếng Trung</option>
                            <option value="en">Tiếng Anh</option>
                            <option value="ja">Tiếng Nhật</option>
                            <option value="ko">Tiếng Hàn</option>
                            <option value="vi">Tiếng Việt</option>
                            <option value="th">Tiếng Thái</option>
                        </select>
                    </label>
                    <label>Số luồng CPU
                        <select id="processOcrParallelism">
                            <option value="1">1 · Ít tải máy</option>
                            <option value="2" selected>2 · Cân bằng</option>
                            <option value="4">4 · Nhanh hơn</option>
                            <option value="6">6</option>
                            <option value="8">8 · Tải CPU cao</option>
                        </select>
                    </label>
                    <label>Số khung hình quét mỗi giây
                        <input id="processOcrFps" type="range" min="0.5" max="10" step="0.5" value="2">
                        <output data-for="processOcrFps">2 fps</output>
                    </label>
                    <label>Ngưỡng tin cậy OCR
                        <input id="processOcrConfidence" type="range" min="0.2" max="0.9" step="0.05" value="0.45">
                        <output data-for="processOcrConfidence">45%</output>
                    </label>
                    <label class="process-check-option">
                        <input id="processOcrUseGpu" type="checkbox">
                        <span>Ưu tiên tăng tốc GPU</span>
                        <small>Nếu Engine không hỗ trợ GPU, tự chạy bằng CPU.</small>
                    </label>
                    <label class="process-check-option">
                        <input id="processOcrMergeSimilar" type="checkbox" checked>
                        <span>Gộp phụ đề OCR giống nhau</span>
                        <small>Giảm dòng trùng do cùng một câu xuất hiện ở nhiều khung hình.</small>
                    </label>
                    <label id="processOcrSimilarityField">Ngưỡng gộp câu giống nhau
                        <input id="processOcrSimilarity" type="range" min="0.5" max="0.98" step="0.02" value="0.82">
                        <output data-for="processOcrSimilarity">82%</output>
                    </label>
                    <p class="process-ocr-note" id="processOcrNote">Quét 2 khung hình/giây là mức cân bằng. Tăng tốc độ sẽ đọc sát hơn nhưng xử lý lâu hơn; lần đầu có thể cần tải model OCR.</p>
                    <small class="process-ocr-note" id="processOcrManualStatus" role="status"></small>
                </div>
                </div>
            </section>
            <section class="process-settings-card process-inspector-panel process-audio-settings-panel" id="processInspectorAudio" data-inspector-panel="audio" role="tabpanel" aria-labelledby="processInspectorTabAudio" tabindex="0" hidden>
                <div class="process-section-heading"><span class="process-panel-icon" aria-hidden="true">${uiIcon('voice', 18)}</span><strong>Âm thanh &amp; giọng đọc</strong><small>Âm lượng, giọng đọc và tốc độ</small></div>
                <div class="process-config-grid">
                <label>Âm lượng audio gốc
                    <input id="processOriginalVolume" type="range" min="0" max="1" step="0.05" value="1">
                    <output data-for="processOriginalVolume">100%</output>
                </label>
                <label>Âm lượng lồng tiếng
                    <input id="processVoiceVolume" type="range" min="0" max="2" step="0.05" value="1">
                    <output data-for="processVoiceVolume">100%</output>
                </label>
                <label>Tốc độ lồng tiếng
                    <input id="processTtsSpeed" type="range" min="0.5" max="1.6" step="0.05" value="1.0">
                    <output data-for="processTtsSpeed">1.00x</output>
                </label>
                <label id="processVoiceField">Giọng lồng tiếng
                    <select id="processVoice">
                        ${renderVoiceOptionsHtml()}
                    </select>
                    <div style="margin-top:6px;display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
                        <button type="button" class="btn secondary" id="processVoicePreviewBtn" style="display:inline-flex;align-items:center;gap:6px;">${uiIcon('voice', 14)} Nghe thử</button>
                        <button type="button" class="btn secondary process-voice-pack-trigger" id="processAudioOpenVoicePacksBtn" style="display:inline-flex;align-items:center;gap:5px;">${uiIcon('download', 13)} Tải bộ ngôn ngữ</button>
                    </div>
                </label>
                </div>
                <div class="process-subsection-title">Tối ưu giọng AI &amp; Tự hạ nhỏ nhạc (Auto-Ducking)</div>
                <div class="process-config-grid" id="processVoiceOptimizeSection">
                    <label class="process-checkbox" style="grid-column:1 / -1;">
                        <input id="processAudioDucking" type="checkbox" checked>
                        <span><strong>Tự hạ nhỏ nhạc nền / tiếng gốc khi giọng AI đọc (Auto-Ducking)</strong> — nhạc tự ép nhỏ mượt khi AI cất giọng, tự tăng lại khi giọng nghỉ</span>
                    </label>
                    <label id="processDuckingLevelField">Mức hạ nhỏ nhạc (Auto-Ducking)
                        <input id="processDuckingLevel" type="range" min="0.15" max="0.95" step="0.05" value="0.65">
                        <output data-for="processDuckingLevel">65%</output>
                    </label>
                    <label>Tối ưu chất âm giọng AI (EQ &amp; nén phòng thu)
                        <select id="processVoiceEnhance">
                            <option value="none">Mặc định (giữ nguyên)</option>
                            <option value="studio">Studio — Rõ nét, lọc ù trầm (khuyên dùng)</option>
                            <option value="warm">Ấm áp — Kể chuyện / Review phim</option>
                            <option value="crisp">Sắc nét — Tin tức / Shorts nhịp nhanh</option>
                        </select>
                    </label>
                    <label class="process-checkbox" style="grid-column:1 / -1;">
                        <input id="processVoiceLoudnorm" type="checkbox">
                        <span><strong>Chuẩn hóa âm lượng chuẩn YouTube (-14 LUFS)</strong> — cân bằng độ lớn đồng đều, tránh clip lúc to lúc nhỏ</span>
                    </label>
                    <label>Cao độ giọng AI (Pitch: trầm ↔ cao)
                        <input id="processVoicePitch" type="range" min="-6" max="6" step="0.5" value="0">
                        <output data-for="processVoicePitch">0 st</output>
                    </label>
                    <label class="process-checkbox" style="grid-column:1 / -1;">
                        <input id="processDubbingLengthSync" type="checkbox" checked>
                        <span><strong>Dịch khớp nhịp nói</strong> (tự cô đọng câu dài để giọng AI không bị tua nhanh)</span>
                    </label>
                    <label style="grid-column:1 / -1;">Từ điển sửa phát âm riêng cho Giọng AI (không đổi chữ Vietsub)
                        <textarea id="processTtsPronunciationDict" rows="2" placeholder="Mỗi dòng 1 cặp, VD:&#10;Bilibili = Bi li bi li&#10;Level = le vồ"></textarea>
                    </label>
                </div>
                <div class="process-subsection-title">Phân tích Video lấy Giới tính &amp; Tên Nhân vật (Đa nhân vật)</div>
                <div class="process-config-grid" id="processCharacterVisionSection">
                    <label class="process-checkbox" style="grid-column:1 / -1;">
                        <input id="processAutoCharacterVision" type="checkbox">
                        <span><strong>Tự động phân tích video bằng AI Vision</strong> — tự nhìn khung hình lấy tên + giới tính từng nhân vật và gán giọng riêng khi lồng tiếng</span>
                    </label>
                    <div style="grid-column:1 / -1;display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
                        <button type="button" class="btn secondary" id="processAnalyzeCharactersBtn">🎭 Quét nhân vật từ Video ngay</button>
                        <small id="processCharacterRosterStatus" style="color:#94a3b8;">Bấm quét để AI xem trực tiếp video, tách nhân vật + giới tính + gợi ý giọng riêng.</small>
                    </div>
                    <div id="processCharacterRosterList" style="grid-column:1 / -1;display:flex;flex-direction:column;gap:8px;" hidden></div>
                </div>
                <div class="process-subsection-title">Nhạc nền</div>
                <details class="process-config-advanced" id="processMusicSection" open>
                    <summary><strong>Nhạc nền đã có / thêm mới</strong><small>Link, tệp trên máy hoặc kho nhạc sạch bản quyền</small></summary>
                    <p>Dán link YouTube/TikTok công khai, link audio/video khác, chọn tệp trên máy hoặc dùng nhạc Mood có sẵn. Nhạc tự lặp vừa chiều dài video và trộn cùng tiếng gốc/Voice.</p>
                    <div class="process-config-grid">
                        <label class="process-bgm-mood-field">Kho nhạc nền Mood sạch bản quyền
                            <div class="process-bgm-mood-row">
                                <select id="processBgmMood">
                                    <option value="">Không dùng nhạc Mood sẵn</option>
                                    <option value="lofi">Lo-fi Chill (Kể chuyện / Review)</option>
                                    <option value="epic">Hào hùng / Tiên hiệp (Epic)</option>
                                    <option value="action">Kịch tính / Hành động</option>
                                    <option value="funny">Vui tươi / Hài hước</option>
                                </select>
                                <button type="button" class="btn secondary" id="processBgmPreviewBtn">${uiIcon('voice', 14)} Nghe thử nhạc</button>
                            </div>
                        </label>
                        <label>Link nhạc / video có nhạc
                            <input id="processMusicUrl" type="url" inputmode="url" placeholder="YouTube, TikTok hoặc https://...">
                        </label>
                        <label>Hoặc chọn audio/video trên máy
                            <input id="processMusicFile" type="file" accept="audio/*,video/*">
                        </label>
                        <label class="process-music-volume-field">
                            <span class="process-music-volume-head">
                                <span>Âm lượng nhạc</span>
                                <output data-for="processMusicVolume">25%</output>
                            </span>
                            <div class="music-volume-control">
                                <input id="processMusicVolume" type="range" min="0" max="2" step="0.01" value="0.25" aria-label="Âm lượng nhạc nền">
                                <input id="processMusicVolumePercent" type="number" min="0" max="200" step="1" value="25" inputmode="numeric" aria-label="Phần trăm âm lượng nhạc nền">
                                <span aria-hidden="true">%</span>
                            </div>
                            <small>0% tắt nhạc · nhập trực tiếp từ 0–200%.</small>
                        </label>
                    </div>
                    <small id="processMusicHint">Không chọn nhạc: video giữ nguyên âm thanh hiện có. Link TikTok công khai được tách audio tự động.</small>
                </details>
            </section>

<section class="process-settings-card process-inspector-panel process-presets-settings-panel" id="processInspectorPresets" data-inspector-panel="presets" role="tabpanel" aria-labelledby="processInspectorTabPresets" tabindex="0" hidden><div class="process-section-heading"><span class="process-panel-icon" aria-hidden="true">${uiIcon('save', 18)}</span><strong>Cấu hình xử lý video</strong><small>Áp Mẫu Video AI đã lưu, tự nhớ thao tác gần nhất &amp; preset</small></div>
            <div class="process-preset-bar">
                <div class="process-section-heading"><strong>Mẫu Video AI đã lưu</strong><small>Mẫu tạo từ trang Mẫu Video AI (ảnh/video mẫu)</small></div>
                <label>Chọn Mẫu Video AI
                    <select id="processStyleTemplateSelect">
                        <option value="">Chọn mẫu đã lưu từ Mẫu Video AI...</option>
                    </select>
                </label>
                <button type="button" class="btn primary" id="applyProcessStyleTemplate" hidden>Áp dụng Mẫu Video AI</button>
                <small id="processStyleTemplateHint">Chọn mẫu đã lưu ở trang Mẫu Video AI để áp ngay bố cục, màu sub bo góc, giọng đọc &amp; logo.</small>
                <hr style="border:none;border-top:1px solid rgba(255,255,255,0.08);margin:8px 0;">
                <label class="process-checkbox"><input id="processAutoRememberConfig" type="checkbox" checked><span>Tự động nhớ thao tác cấu hình gần nhất cho video sau</span></label>
                <div class="process-section-heading"><strong>Preset</strong><small>Lưu và dùng lại thiết lập yêu thích</small></div>
                <label>Chọn cấu hình
                    <select id="processPresetSelect">
                        <option value="">Không dùng preset</option>
                    </select>
                </label>
                <input id="processPresetName" aria-label="Tên cấu hình mới" placeholder="Tên cấu hình mới">
                <div class="process-preset-actions">
                    <button type="button" class="btn secondary" id="updateProcessPreset" hidden>Cập nhật preset đang chọn</button>
                    <button type="button" class="btn secondary" id="saveProcessPreset">Lưu thành preset mới</button>
                    <button type="button" class="btn secondary" id="deleteProcessPreset">Xóa</button>
                </div>
                <small id="processPresetStatus">Tự động lưu thao tác gần nhất. Chọn preset sẽ áp dụng ngay.</small>
            </div>

</section>
<section class="process-settings-card process-inspector-panel" id="processInspectorAdvanced" data-inspector-panel="advanced" role="tabpanel" aria-labelledby="processInspectorTabAdvanced" tabindex="0" hidden>
    <div class="process-section-heading"><span class="process-panel-icon" aria-hidden="true">${uiIcon('sparkles', 18)}</span><strong>Tính năng nâng cao</strong><small>Chống bản quyền, cắt khoảng lặng, 2 giọng đọc, nhạc Mood &amp; CTA</small></div>
    <div class="process-config-grid">
        <div class="process-subsection-title" style="border-top:none;padding-top:0;">Chống Reused Content &amp; Nhịp độ</div>
        <label class="process-check-option">
            <input id="processAntiReuse" type="checkbox">
            <span>Gói chống Reused Content</span>
            <small>Zoom nhẹ 1.04x + tốc độ 1.03x để né quét trùng lặp.</small>
        </label>
        <label class="process-check-option">
            <input id="processAntiReuseMirror" type="checkbox">
            <span>Lật gương video (Mirror)</span>
            <small>Lật ngang khung hình gốc (giữ phụ đề đúng chiều).</small>
        </label>
        <label class="process-check-option">
            <input id="processAntiReuseColor" type="checkbox">
            <span>Chỉnh màu nhẹ (Contrast/Sat)</span>
            <small>Tăng nhẹ tương phản &amp; bão hòa đổi chữ ký hình.</small>
        </label>
        <label class="process-check-option">
            <input id="processTrimSilence" type="checkbox">
            <span>Cắt khoảng lặng thừa</span>
            <small>Tự động cắt bỏ đoạn im lặng &gt; 1.2 giây cho nhịp nhanh.</small>
        </label>
        <div class="process-subsection-title">Âm thanh nâng cao &amp; Nhạc nền sạch</div>
        <label class="process-check-option">
            <input id="processVocalSeparation" type="checkbox">
            <span>Tách giọng gốc giữ SFX/Nhạc</span>
            <small>Xóa tiếng nói gốc, giữ lại hiệu ứng &amp; nhạc nền.</small>
        </label>
        <label class="process-check-option">
            <input id="processMultiVoice" type="checkbox">
            <span>Đọc 2 giọng (Hội thoại Nam/Nữ)</span>
            <small>Tự luân phiên 2 giọng đọc cho các câu đối thoại.</small>
        </label>
        <label>Giọng nhân vật 2
            <select id="processSecondaryVoice">
                <option value="Nam Minh">Nam Minh (Nam)</option>
                <option value="Trúc Ly">Trúc Ly (Nữ)</option>
                <option value="Hoài My">Hoài My (Nữ)</option>
            </select>
        </label>
        <div class="process-subsection-title">Tag bay chống Reup</div>
        <label style="grid-column:1 / -1;">
            Chữ tag bay bất định toàn video (chữ trắng, mờ nhẹ, dễ nhìn)
            <input id="processFloatingTagText" type="text" maxlength="80" placeholder="Ví dụ: @TenKenhCuaBan hoặc ReupAI.cloud — để trống = tắt">
            <small>Tag trôi ngẫu nhiên khắp khung hình theo quỹ đạo khó đoán, khó cắt/che, giúp tránh bị reup.</small>
        </label>
        <div class="process-subsection-title">CTA cuối video &amp; Từ điển Series</div>
        <label class="process-check-option" style="grid-column:1 / -1;">
            <input id="processOutroCtaEnabled" type="checkbox">
            <span>Tự chèn CTA &quot;Đăng ký kênh&quot; (5 giây cuối)</span>
            <small>Hiển thị banner kêu gọi đăng ký/xem tập tiếp ở 5s cuối.</small>
        </label>
        <label style="grid-column:1 / -1;">
            Nội dung chữ CTA (5 giây cuối)
            <input id="processOutroCtaText" type="text" placeholder="Đăng ký kênh để xem tập tiếp theo!">
        </label>
        <label class="process-check-option" style="grid-column:1 / -1;">
            <input id="processAutoThumbEnabled" type="checkbox">
            <span>Tự tạo &amp; lưu Thumbnail 1280×720 theo bố cục nhanh (AI tự thay chữ CTR hot)</span>
            <small>Tự cắt khung từ video thành phẩm, áp bố cục Thumbnail Studio đã chọn và tự thay chữ CTR hot.</small>
        </label>
        <label style="grid-column:1 / -1;">
            Bố cục Thumbnail nhanh
            <select id="processAutoThumbPreset">
                <option value="review">Review phim (Đỏ · Vàng nổi)</option>
                <option value="shock">Sốc / Drama (Cam · Vàng)</option>
                <option value="top">Top danh sách (Xanh · Trắng)</option>
                <option value="mystery">Bí ẩn (Tím · Vàng)</option>
                <option value="breaking">Tin nóng (Đỏ đậm)</option>
                <option value="minimal">Tối giản</option>
            </select>
        </label>
        <label class="process-check-option" style="grid-column:1 / -1;">
            <input id="processAutoGlossary" type="checkbox" checked>
            <span>AI tự nhận diện nhân vật từ thoại &amp; đặt tên Hán Việt tự động</span>
            <small>Tự động quét lời thoại video để nhận diện tên nhân vật, tông môn, thuật ngữ và chuyển sang tên Hán Việt thống nhất xuyên suốt tập phim.</small>
        </label>
        <div style="grid-column:1 / -1;display:flex;flex-direction:column;gap:6px;">
            <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;">
                <label for="processGlossary" style="margin:0;font-weight:600;">Từ điển nhân vật / thuật ngữ Series (tùy chọn, 1 dòng/từ)</label>
                <button type="button" class="btn secondary" id="processAutoExtractGlossaryBtn" style="height:28px;min-height:28px;padding:0 10px;font-size:11.5px;display:inline-flex;align-items:center;gap:5px;">${uiIcon('sparkles', 13)} AI tự trích xuất Hán Việt</button>
            </div>
            <textarea id="processGlossary" rows="3" placeholder="Ví dụ:&#10;萧炎 = Tiêu Viêm&#10;斗气 = Đấu Khí&#10;(Để trống vẫn tự động nhận diện từ thoại khi bật AI ở trên)" style="width:100%;margin-top:0;resize:vertical;"></textarea>
            <small id="processAutoGlossaryStatus" style="color:var(--text-muted, #9aa4b2);">Mẹo: Bấm "AI tự trích xuất Hán Việt" để xem &amp; chỉnh tên nhân vật trước, hoặc để AI tự nhận diện từ toàn bộ lời thoại lúc xử lý.</small>
        </div>
    </div>
</section>
            </div>
                <div class="process-output-review">
                <section class="process-output-summary" id="processOutputSummary" aria-labelledby="processOutputSummaryTitle">
                    <header><h4 id="processOutputSummaryTitle">Tóm tắt đầu ra</h4><span class="process-output-mode" data-output-summary="mode">Vietsub + Voice</span></header>
                    <dl>
                        <div><dt>${uiIcon('video', 13)} Khung hình</dt><dd data-output-summary="frame">Giữ tỷ lệ gốc</dd></div>
                        <div><dt>${uiIcon('captions', 13)} Lời thoại</dt><dd data-output-summary="language">Tự nhận diện → Tiếng Việt</dd></div>
                        <div data-output-summary-row="voice"><dt>${uiIcon('voice', 13)} Giọng đọc</dt><dd style="display:inline-flex;align-items:center;gap:6px;flex-wrap:wrap;justify-content:flex-end;"><select id="processSummaryTargetLang" aria-label="Chọn ngôn ngữ lồng tiếng" style="max-width:142px;height:28px;font-size:11px;padding:0 7px;">${renderInstalledTargetLanguageOptionsHtml()}</select><span data-output-summary="voice" hidden>Trúc Ly</span><select id="processSummaryVoice" aria-label="Chọn giọng đọc nhanh" style="max-width:190px;height:28px;font-size:11.5px;padding:0 8px;">${renderVoiceOptionsHtml()}</select><button type="button" class="btn secondary" id="processSummaryVoicePreviewBtn" style="height:28px;min-height:28px;padding:0 9px;font-size:11px;display:inline-flex;align-items:center;gap:5px;">${uiIcon('voice', 13)} Nghe thử</button><button type="button" class="btn secondary process-voice-pack-trigger" id="processOpenVoicePacksBtn" title="Tải thêm bộ ngôn ngữ lồng tiếng AI (23 ngôn ngữ)" style="height:28px;min-height:28px;padding:0 9px;font-size:11px;display:inline-flex;align-items:center;gap:5px;">${uiIcon('download', 12)} Tải bộ ngôn ngữ</button></dd></div>
                    </dl>
                    <div class="process-voice-pack-drawer" id="processVoicePackDrawer" hidden>
                        <div class="process-voice-pack-head">
                            <div>
                                <strong>Bộ ngôn ngữ lồng tiếng AI (${TARGET_LANGUAGE_OPTIONS.length} ngôn ngữ)</strong>
                                <small id="processVoicePackStatus">Chọn tải thêm bộ ngôn ngữ để mở khóa giọng đọc Nam/Nữ tự nhiên.</small>
                            </div>
                            <div class="process-voice-pack-head-tools">
                                <input type="search" id="processVoicePackSearch" placeholder="Tìm: Thái, Nhật, Hàn, Pháp, Hindi…" aria-label="Tìm bộ ngôn ngữ lồng tiếng">
                                <button type="button" class="btn secondary" id="processCloseVoicePacksBtn">✕ Đóng</button>
                            </div>
                        </div>
                        <div class="process-voice-pack-grid" id="processVoicePackGrid"></div>
                    </div>
                    <div class="process-output-tags">
                        <span title="Phong cách phụ đề" data-output-summary="style">Minimal Clean</span>
                        <span title="Thời lượng xử lý" data-output-summary="duration">Toàn bộ video</span>
                        <span title="Vùng mờ phụ đề gốc">Mờ sub: <span data-output-summary="blur">Tự nhận diện</span></span>
                    </div>
                </section>
                </div>
                </div>

            </aside>
            </div>
            <div class="process-config-actions">
                <button type="button" class="btn secondary" id="resetProcessConfig">${uiIcon('reset', 16)} Đặt lại mặc định</button>
                <div class="process-config-actions-main">
                <button type="button" class="btn secondary" id="cancelProcessConfig">Hủy</button>
                <button type="button" class="btn secondary" id="processWizardPrev" hidden>← Bước trước</button>
                <button type="button" class="btn primary" id="processWizardNext" hidden>Bước tiếp →</button>
                <button type="button" class="btn secondary" id="enqueueProcessConfig" hidden title="Xếp video này vào hàng đợi xử lý nối tiếp (hỗ trợ tự hạ nhiệt GPU &amp; hẹn giờ)">${uiIcon('plus', 15)} Thêm hàng đợi</button>
                <button type="submit" class="btn primary" id="runProcessConfig">${uiIcon('sparkles', 16)} Bắt đầu xử lý</button>
                </div>
            </div>
        </form>
    `;
    document.body.appendChild(dialog);

    let reviewDialog = document.getElementById('processTranscriptReviewDialog');
    if (!reviewDialog) {
        reviewDialog = document.createElement('dialog');
        reviewDialog.id = 'processTranscriptReviewDialog';
        reviewDialog.className = 'process-transcript-review-dialog';
        reviewDialog.setAttribute('aria-labelledby', 'processTranscriptReviewTitle');
        reviewDialog.innerHTML = `
            <div class="process-transcript-review-shell">
                <header class="process-transcript-review-head">
                    <div class="process-transcript-review-title">
                        <span class="process-transcript-step">QUY TRÌNH XỬ LÝ VIDEO</span>
                        <h2 id="processTranscriptReviewTitle">Duyệt bản dịch tiếng Việt</h2>
                        <p id="processTranscriptReviewDescription">Xem đúng đoạn video, sửa câu tiếng Việt và thời gian trước khi xuất.</p>
                    </div>
                    <button type="button" class="btn secondary" id="processTranscriptReviewClose" aria-label="Quay lại thiết lập">Quay lại</button>
                </header>
                <nav class="process-transcript-stepper" aria-label="Các bước xử lý">
                    <span class="is-current" id="processTranscriptStepRecognize" aria-current="step"><b>1</b> Nhận diện <small>0%</small></span><i aria-hidden="true"></i>
                    <span id="processTranscriptStepReview"><b>2</b> Dịch &amp; duyệt <small>0%</small></span><i aria-hidden="true"></i>
                    <span id="processTranscriptStepExport"><b>3</b> Xuất thành phẩm <small>0%</small></span>
                </nav>
                <div class="process-transcript-progress" role="progressbar" aria-label="Tiến độ nhận diện lời thoại" aria-valuemin="0" aria-valuemax="100" aria-valuenow="0"><span id="processTranscriptProgressFill"></span></div>
                <div class="process-transcript-review-status" id="processTranscriptReviewStatus" role="status">Đang nhận diện lời thoại…</div>
                <main class="process-transcript-review-workspace">
                    <section class="process-transcript-preview-panel" aria-label="Xem trước video">
                        <div class="process-transcript-panel-heading"><span>VIDEO NGUỒN</span><small id="processTranscriptScanPosition">Đang chuẩn bị quét</small></div>
                        <div class="process-transcript-preview-player">
                            <video id="processTranscriptReviewPreview" crossorigin="anonymous" controls muted playsinline preload="metadata"></video>
                            <div class="process-transcript-preview-loading" id="processTranscriptPreviewLoading" role="status">Đang mở video xem trước…</div>
                            <button type="button" class="btn secondary process-transcript-preview-retry" id="processTranscriptPreviewRetry" hidden>Thử tải lại video</button>
                        </div>
                    </section>
                    <section class="process-ocr-result-section" aria-label="Bản dịch tiếng Việt">
                        <div class="process-transcript-panel-heading"><span>BẢN DỊCH TIẾNG VIỆT</span><small>Sửa bản dịch · mở câu gốc để đối chiếu</small></div>
                        <div class="process-ocr-table-wrap"><table class="process-ocr-table"><thead><tr><th>#</th><th>THỜI GIAN</th><th>TIẾNG VIỆT · CÓ THỂ SỬA</th><th></th></tr></thead><tbody class="process-ocr-lines" id="processTranscriptReviewLines" aria-live="polite"><tr class="process-ocr-empty"><td colspan="4">Các bản dịch sẽ hiện ở đây sau khi nhận diện.</td></tr></tbody></table></div>
                    </section>
                </main>
                <footer class="process-transcript-review-actions">
                    <div class="process-transcript-review-footnote">Tự tiếp tục xuất khi dịch xong. Bạn có thể tạm dừng để chỉnh bản dịch.</div>
                    <div class="process-transcript-review-buttons"><button type="button" class="btn primary" id="processTranscriptReviewSkip">Bỏ qua duyệt · Tiếp tục xử lý</button>
                    <button type="button" class="btn secondary" id="processTranscriptTranslationRetry" hidden>Thử dịch lại</button>
                    <a class="btn secondary" id="processTranscriptEngineUpdate" href="/api/engine/download" target="_blank" rel="noopener" hidden>Tải bản cập nhật Engine</a>
                    <button type="button" class="btn secondary" id="processTranscriptReviewPause">Tạm dừng để sửa</button>
                    <button type="button" class="btn primary" id="processTranscriptReviewConfirm" disabled hidden>Tiếp tục xuất</button></div>
                </footer>
            </div>`;
        document.body.appendChild(reviewDialog);
    }

    const close = () => dialog.close();
    dialog.querySelector('#closeProcessConfig').onclick = close;
    dialog.querySelector('#cancelProcessConfig').onclick = close;
    const syncMusicVolume = source => {
        const slider = dialog.querySelector('#processMusicVolume');
        const percent = dialog.querySelector('#processMusicVolumePercent');
        const output = dialog.querySelector('output[data-for="processMusicVolume"]');
        const raw = source === percent ? Number(percent.value) / 100 : Number(slider.value);
        const normalized = Number.isFinite(raw) ? Math.min(2, Math.max(0, raw)) : 0.25;
        slider.value = String(normalized);
        percent.value = String(Math.round(normalized * 100));
        output.textContent = `${Math.round(normalized * 100)}%`;
    };
    const musicSlider = dialog.querySelector('#processMusicVolume');
    const musicPercent = dialog.querySelector('#processMusicVolumePercent');
    ['input', 'change'].forEach(evt => {
        musicSlider?.addEventListener(evt, () => syncMusicVolume(musicSlider));
        musicPercent?.addEventListener(evt, () => syncMusicVolume(musicPercent));
    });

    ['processOriginalVolume', 'processVoiceVolume', 'processTtsSpeed', 'processDuckingLevel', 'processVoicePitch'].forEach(id => {
        const input = dialog.querySelector(`#${id}`);
        const output = dialog.querySelector(`output[data-for="${id}"]`);
        const updateOutput = () => {
            if (!output || !input) return;
            if (id === 'processTtsSpeed') {
                output.textContent = `${Number(input.value).toFixed(2)}x`;
            } else if (id === 'processVoicePitch') {
                const n = Number(input.value);
                output.textContent = `${n > 0 ? '+' : ''}${n} st`;
            } else {
                output.textContent = `${Math.round(Number(input.value) * 100)}%`;
            }
        };
        ['input', 'change'].forEach(evt => input?.addEventListener(evt, updateOutput));
    });
    const ocrRangeFormats = {
        processOcrFps: value => `${Number(value).toLocaleString('vi-VN')} fps`,
        processOcrConfidence: value => `${Math.round(Number(value) * 100)}%`,
        processOcrSimilarity: value => `${Math.round(Number(value) * 100)}%`,
    };
    Object.entries(ocrRangeFormats).forEach(([id, format]) => {
        const input = dialog.querySelector(`#${id}`);
        const output = dialog.querySelector(`output[data-for="${id}"]`);
        const updateOutput = () => { if (output && input) output.textContent = format(input.value); };
        ['input', 'change'].forEach(evt => input?.addEventListener(evt, updateOutput));
    });
    return dialog;
}

