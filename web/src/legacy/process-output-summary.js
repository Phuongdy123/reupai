// Shows the current output settings without changing the processing configuration.
export function bindProcessOutputSummary(dialog, { mode, signal }) {
    const summary = dialog.querySelector('#processOutputSummary');
    const form = dialog.querySelector('form');
    if (!summary || signal?.aborted) return { refresh: () => {} };

    const value = id => dialog.querySelector(`#${id}`)?.value ?? '';
    const selectedLabel = (id, fallback = '') => {
        const select = dialog.querySelector(`#${id}`);
        return select?.selectedOptions?.[0]?.textContent?.trim().replace(/\s+/g, ' ') || fallback;
    };
    const write = (name, text) => {
        const field = summary.querySelector(`[data-output-summary="${name}"]`);
        if (field && field.textContent !== text) field.textContent = text;
    };
    const refresh = () => {
        if (signal?.aborted) return;
        const language = value('processSourceLanguage') || 'auto';
        const targetLang = value('processTargetLanguage') || 'vi';
        const targetLabel = selectedLabel('processTargetLanguage', 'Tiếng Việt').replace(/\s*\(Mặc định\)\s*/gi, '').trim();
        const transcriptSource = value('processTranscriptSource') || 'audio';
        const sourceLabel = transcriptSource === 'video_subtitles'
            ? `Chữ trên video · ${value('processOcrLanguage') === 'auto' ? 'đa ngôn ngữ' : selectedLabel('processOcrLanguage', 'Tự nhận diện')}`
            : 'Tự nhận diện lời thoại';
        const languageLabel = language === 'auto'
            ? `${sourceLabel} → ${targetLabel}`
            : language === targetLang
                ? `${sourceLabel} → ${targetLabel}`
                : `${sourceLabel} · ${selectedLabel('processSourceLanguage', language)} → ${targetLabel}`;
        const width = Number(value('processBlurWidth'));
        const height = Number(value('processBlurHeight'));
        const blurPreset = value('processBlurPreset');
        const speed = Number(value('processTtsSpeed'));
        const voice = selectedLabel('processVoice', 'Giọng mặc định').replace(/\s*\(mặc định\)\s*/gi, '').trim();
        const hasSelectedRegion = Number.isFinite(width) && width > 0
            && Number.isFinite(height) && height > 0;

        const activeMode = dialog.dataset.mode === 'subtitle'
            ? 'subtitle'
            : (dialog.dataset.mode === 'voiceover' ? 'voiceover' : (mode === 'subtitle' ? 'subtitle' : 'voiceover'));
        const baseMode = value('processOutputFormat') === 'srt' ? 'Chỉ SRT' : activeMode === 'subtitle' ? 'Vietsub' : 'Vietsub + Voice';
        const extraTags = [];
        if (dialog.querySelector('#processAntiReuse')?.checked) extraTags.push('Anti-Reuse');
        if (dialog.querySelector('#processVocalSeparation')?.checked) extraTags.push('Giữ SFX');
        write('mode', extraTags.length ? `${baseMode} · ${extraTags.join(' + ')}` : baseMode);
        write('frame', value('processAspectRatio')
            ? selectedLabel('processAspectRatio', 'Giữ tỷ lệ gốc')
            : 'Giữ tỷ lệ gốc');
        write('language', languageLabel);
        write('voice', Number.isFinite(speed) && speed > 0 ? `${voice} · ${speed.toFixed(2)}x` : voice);
        write('style', selectedLabel('processSubtitleStyle', 'Minimal Clean'));
        write('duration', value('processPreviewSeconds')
            ? selectedLabel('processPreviewSeconds', 'Toàn bộ video')
            : 'Toàn bộ video');
        const eraseModeVal = value('processEraseMode') || 'blur';
        const eraseLabel = eraseModeVal === 'inpaint'
            ? 'Inpaint (Không mờ)'
            : eraseModeVal === 'delogo'
                ? 'Delogo (Không mờ)'
                : 'Làm mờ gốc';
        const regionLabel = dialog.querySelector('#processSourceNoSub')?.checked
            ? 'Không xóa'
            : hasSelectedRegion ? 'Vùng đã chọn'
                : blurPreset ? selectedLabel('processBlurPreset', 'Theo vị trí đã chọn') : 'Tự nhận diện';
        write('blur', dialog.querySelector('#processSourceNoSub')?.checked ? regionLabel : `${eraseLabel} · ${regionLabel}`);
        summary.querySelectorAll('[data-output-summary-row="voice"]').forEach(row => {
            const hidden = activeMode === 'subtitle' || value('processOutputFormat') === 'srt';
            if (row.hidden !== hidden) row.hidden = hidden;
        });
    };

    form?.addEventListener('input', refresh, { signal, capture: true });
    form?.addEventListener('change', refresh, { signal, capture: true });
    refresh();
    return { refresh };
}
