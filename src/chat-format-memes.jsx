import React, { useMemo, useState } from 'react';
import {
  MEME_CATEGORIES,
  MEME_PALETTES,
  MEME_TEMPLATES,
  QUICK_REACTION_EMOJIS,
  applyFormatToken,
  parseFormattedSegments,
  sanitizeMemePayload
} from './chat-format-utils';

export {
  MEME_CATEGORIES,
  MEME_PALETTES,
  MEME_TEMPLATES,
  QUICK_REACTION_EMOJIS,
  applyFormatToken,
  parseFormattedSegments,
  sanitizeMemePayload
};

/**
 * Tap-to-reveal blurred whisper span for ||secret text|| formatting.
 */
function WhisperSpan({ children }) {
  const [revealed, setRevealed] = useState(false);
  return (
    <button
      type="button"
      className={`ad-whisper-chip ${revealed ? 'revealed' : ''}`}
      onClick={(e) => {
        e.stopPropagation();
        setRevealed((prev) => !prev);
      }}
      title={revealed ? 'Tap to hide whisper' : 'Tap to reveal secret whisper'}
    >
      {children}
    </button>
  );
}

/**
 * Renders formatted chat text (*bold*, _italic_, ~strike~, ||whisper||)
 * while delegating plain text segments to the brand-link highlighter.
 */
export function renderFormattedChatText(text, renderPlainSegment) {
  const segments = parseFormattedSegments(text);
  return segments.map((seg, idx) => {
    const content = typeof renderPlainSegment === 'function' ? renderPlainSegment(seg.value) : seg.value;
    if (seg.type === 'bold') {
      return (
        <strong key={idx} className="ad-fmt-bold">
          {content}
        </strong>
      );
    }
    if (seg.type === 'italic') {
      return (
        <em key={idx} className="ad-fmt-italic">
          {content}
        </em>
      );
    }
    if (seg.type === 'strike') {
      return (
        <del key={idx} className="ad-fmt-strike">
          {content}
        </del>
      );
    }
    if (seg.type === 'whisper') {
      return <WhisperSpan key={idx}>{content}</WhisperSpan>;
    }
    return <React.Fragment key={idx}>{content}</React.Fragment>;
  });
}

/**
 * Compact, tactile message formatting toolbar sitting directly above the chat input.
 */
export function ChatFormatToolbar({
  inputRef,
  value,
  onChange,
  onOpenMemes,
  onOpenBrands,
  activeDrawer = 'none'
}) {
  function handleFormat(type) {
    const el = inputRef?.current;
    const start = el && typeof el.selectionStart === 'number' ? el.selectionStart : value.length;
    const end = el && typeof el.selectionEnd === 'number' ? el.selectionEnd : value.length;
    const result = applyFormatToken(value, type, start, end);
    onChange(result.text);
    requestAnimationFrame(() => {
      if (el) {
        el.focus();
        try {
          el.setSelectionRange(result.cursor, result.cursor);
        } catch {
          // ignore on unsupported inputs
        }
      }
    });
  }

  return (
    <div className="ad-format-bar" role="toolbar" aria-label="Message formatting and quick drops">
      <div className="ad-format-group">
        <button
          type="button"
          className="ad-fmt-btn"
          onClick={() => handleFormat('bold')}
          aria-label="Bold text"
          title="Bold (*text*)"
        >
          <strong>B</strong>
        </button>
        <button
          type="button"
          className="ad-fmt-btn"
          onClick={() => handleFormat('italic')}
          aria-label="Italic text"
          title="Italic (_text_)"
        >
          <em>I</em>
        </button>
        <button
          type="button"
          className="ad-fmt-btn"
          onClick={() => handleFormat('strike')}
          aria-label="Strikethrough text"
          title="Strikethrough (~text~)"
        >
          <span style={{ textDecoration: 'line-through' }}>S</span>
        </button>
        <button
          type="button"
          className="ad-fmt-btn ad-fmt-whisper-btn"
          onClick={() => handleFormat('whisper')}
          aria-label="Insert secret whisper"
          title="Tap-to-reveal whisper (||secret||)"
        >
          Whisper
        </button>
      </div>

      <div className="ad-format-group">
        <button
          type="button"
          className={`ad-fmt-feature-btn ${activeDrawer === 'memes' ? 'active' : ''}`}
          onClick={onOpenMemes}
        >
          Memes
        </button>
        <button
          type="button"
          className={`ad-fmt-feature-btn ${activeDrawer === 'store' ? 'active' : ''}`}
          onClick={onOpenBrands}
        >
          Brands &amp; Dates
        </button>
      </div>
    </div>
  );
}

/**
 * Crisp, self-contained interactive visual Meme Card rendered inside chat bubbles.
 */
export function MemeMessageCard({ memeMeta }) {
  if (!memeMeta) return null;
  const palette = MEME_PALETTES[memeMeta.palette] || MEME_PALETTES.rose;

  return (
    <div
      className="ad-meme-card"
      style={{
        background: palette.bg,
        borderColor: palette.border
      }}
      onClick={(e) => e.stopPropagation()}
    >
      <div className="ad-meme-card-top">
        <span className="ad-meme-vibe-tag" style={{ color: palette.accent }}>
          {memeMeta.vibeTag || memeMeta.category || 'MEME DROP'}
        </span>
        <span className="ad-meme-sticker" aria-hidden="true">
          {memeMeta.sticker || '😂'}
        </span>
      </div>

      {memeMeta.topText && <p className="ad-meme-caption-top">{memeMeta.topText}</p>}
      <div className="ad-meme-divider" style={{ background: palette.border }} />
      {memeMeta.bottomText && <p className="ad-meme-caption-bottom">{memeMeta.bottomText}</p>}
    </div>
  );
}

/**
 * Interactive Gen-Z & Desi Meme Studio Drawer — tap to drop or customize top/bottom captions.
 */
export function MemeStudioDrawer({ open, onClose, onSendMeme }) {
  const [category, setCategory] = useState('All');
  const [selectedTemplate, setSelectedTemplate] = useState(MEME_TEMPLATES[0]);
  const [customTop, setCustomTop] = useState(MEME_TEMPLATES[0].topText);
  const [customBottom, setCustomBottom] = useState(MEME_TEMPLATES[0].bottomText);
  const [customPalette, setCustomPalette] = useState(MEME_TEMPLATES[0].palette);
  const [showCustomEditor, setShowCustomEditor] = useState(false);

  const visibleTemplates = useMemo(() => {
    if (category === 'All') return MEME_TEMPLATES;
    return MEME_TEMPLATES.filter((m) => m.category === category);
  }, [category]);

  if (!open) return null;

  function handlePickTemplate(tpl) {
    setSelectedTemplate(tpl);
    setCustomTop(tpl.topText);
    setCustomBottom(tpl.bottomText);
    setCustomPalette(tpl.palette);
  }

  function handleSendCustom(e) {
    e.preventDefault();
    const payload = sanitizeMemePayload({
      id: selectedTemplate.id,
      title: selectedTemplate.title,
      category: selectedTemplate.category,
      sticker: selectedTemplate.sticker,
      vibeTag: selectedTemplate.vibeTag,
      palette: customPalette,
      topText: customTop,
      bottomText: customBottom
    });
    if (payload && onSendMeme) {
      onSendMeme(payload);
    }
  }

  return (
    <div className="ad-collapsible-drawer ad-meme-drawer" role="region" aria-label="Meme Studio">
      <div className="ad-drawer-head">
        <div>
          <strong>Meme Drops</strong>
          <span className="ad-drawer-sub">Tap any meme to send or remix the caption</span>
        </div>
        <div className="ad-drawer-head-actions">
          <button
            type="button"
            className={`ad-tool-btn ${showCustomEditor ? 'active' : ''}`}
            onClick={() => setShowCustomEditor((prev) => !prev)}
          >
            {showCustomEditor ? 'Browse Memes' : 'Remix Caption'}
          </button>
          <button type="button" className="ad-btn-close" onClick={onClose}>
            ✕
          </button>
        </div>
      </div>

      <div className="ad-meme-cats" role="tablist" aria-label="Meme categories">
        {MEME_CATEGORIES.map((cat) => (
          <button
            key={cat}
            type="button"
            role="tab"
            aria-selected={category === cat}
            className={`ad-cat-tab ${category === cat ? 'active' : ''}`}
            onClick={() => setCategory(cat)}
          >
            {cat}
          </button>
        ))}
      </div>

      {showCustomEditor ? (
        <form className="ad-meme-editor" onSubmit={handleSendCustom}>
          <MemeMessageCard
            memeMeta={{
              ...selectedTemplate,
              topText: customTop || 'TOP LINE...',
              bottomText: customBottom || 'PUNCHLINE...',
              palette: customPalette
            }}
          />
          <div className="ad-meme-editor-fields">
            <label>
              <span>Top Line</span>
              <input
                type="text"
                maxLength={120}
                value={customTop}
                onChange={(e) => setCustomTop(e.target.value)}
                placeholder="Top meme text..."
              />
            </label>
            <label>
              <span>Punchline</span>
              <input
                type="text"
                maxLength={120}
                value={customBottom}
                onChange={(e) => setCustomBottom(e.target.value)}
                placeholder="Bottom punchline..."
              />
            </label>
            <div className="ad-meme-palette-row">
              {Object.keys(MEME_PALETTES).map((pKey) => (
                <button
                  key={pKey}
                  type="button"
                  className={`ad-palette-swatch ${customPalette === pKey ? 'active' : ''}`}
                  style={{ background: MEME_PALETTES[pKey].bg }}
                  onClick={() => setCustomPalette(pKey)}
                  aria-label={`Color theme ${pKey}`}
                />
              ))}
              <button type="submit" className="ad-btn ad-btn-primary ad-meme-send-btn">
                Send Meme →
              </button>
            </div>
          </div>
        </form>
      ) : (
        <div className="ad-meme-grid">
          {visibleTemplates.map((tpl) => {
            const pal = MEME_PALETTES[tpl.palette] || MEME_PALETTES.rose;
            return (
              <div
                key={tpl.id}
                className="ad-meme-tile"
                style={{ background: pal.bg, borderColor: pal.border }}
              >
                <div className="ad-meme-tile-head">
                  <span>{tpl.sticker}</span>
                  <small style={{ color: pal.accent }}>{tpl.category}</small>
                </div>
                <p className="ad-meme-tile-top">{tpl.topText}</p>
                <p className="ad-meme-tile-bottom">{tpl.bottomText}</p>
                <div className="ad-meme-tile-actions">
                  <button
                    type="button"
                    className="ad-meme-drop-btn"
                    onClick={() => onSendMeme && onSendMeme(sanitizeMemePayload(tpl))}
                  >
                    Send
                  </button>
                  <button
                    type="button"
                    className="ad-meme-remix-btn"
                    onClick={() => {
                      handlePickTemplate(tpl);
                      setShowCustomEditor(true);
                    }}
                  >
                    Edit
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

/**
 * Subtle hover/tap emoji reaction bar on each chat bubble.
 */
export function MessageReactionBar({ messageId, reactions = {}, myRole = 'creator', onReact }) {
  const [pickerOpen, setPickerOpen] = useState(false);
  const activeEmojis = Object.values(reactions || {}).filter(Boolean);

  return (
    <div className="ad-react-row">
      {activeEmojis.length > 0 && (
        <span className="ad-react-pills" aria-label="Message reactions">
          {activeEmojis.map((em, i) => (
            <span key={`${em}-${i}`} className="ad-react-badge">
              {em}
            </span>
          ))}
        </span>
      )}

      <button
        type="button"
        className="ad-react-trigger"
        aria-label="React to message"
        onClick={(e) => {
          e.stopPropagation();
          setPickerOpen((prev) => !prev);
        }}
      >
        {pickerOpen ? '×' : '+'}
      </button>

      {pickerOpen && (
        <div className="ad-react-picker" role="group" aria-label="Quick reactions">
          {QUICK_REACTION_EMOJIS.map((em) => (
            <button
              key={em}
              type="button"
              className={`ad-react-option ${reactions?.[myRole] === em ? 'active' : ''}`}
              onClick={(e) => {
                e.stopPropagation();
                setPickerOpen(false);
                if (onReact) onReact(messageId, em);
              }}
            >
              {em}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
