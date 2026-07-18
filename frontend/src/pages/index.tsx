import React, { useState, useRef, useEffect } from 'react';
import Box from '@mui/material/Box';
import Stack from '@mui/material/Stack';
import Typography from '@mui/material/Typography';
import Button from '@mui/material/Button';
import TextField from '@mui/material/TextField';
import Tabs from '@mui/material/Tabs';
import Tab from '@mui/material/Tab';
import Chip from '@mui/material/Chip';
import CircularProgress from '@mui/material/CircularProgress';
import LinearProgress from '@mui/material/LinearProgress';
import Alert from '@mui/material/Alert';
import Divider from '@mui/material/Divider';
import IconButton from '@mui/material/IconButton';
import LinkIcon from '@mui/icons-material/Link';
import UploadFileIcon from '@mui/icons-material/UploadFile';
import NotesIcon from '@mui/icons-material/Notes';
import RestartAltIcon from '@mui/icons-material/RestartAlt';
import ContentCopyIcon from '@mui/icons-material/ContentCopy';
import VpnKeyIcon from '@mui/icons-material/VpnKey';
import Dialog from '@mui/material/Dialog';
import DialogTitle from '@mui/material/DialogTitle';
import DialogContent from '@mui/material/DialogContent';
import DialogActions from '@mui/material/DialogActions';
import { useClaudeTokens } from '@/shared/styles/ThemeContext';
import { PANEL_RUN_URL, PANEL_RUN_FILE, PANEL_RUN_TEXT, PANEL_SET_KEY, PANEL_HAS_KEY } from '@/shared/state/API_ENDPOINTS';

type Reaction = {
  persona: string;
  verdict: 'BUY' | 'TRIAL' | 'INTERESTED' | 'SKEPTICAL' | 'REJECT';
  objection: string;
  confidence: number;
  quote: string;
  fix: string;
};

type PanelResult = {
  brief: string;
  reactions: Reaction[];
  interested_pct: number;
  lanes: {
    interested: { persona: string; verdict: string; quote: string }[];
    dead: { persona: string; verdict: string; quote: string }[];
    needs_human_review: { persona: string; confidence: number; quote: string }[];
  };
  top_objections: { objection: string; count: number; personas: string[] }[];
  rewritten_pitch: string;
  one_line_verdict: string;
};

const VERDICT_COLORS: Record<string, string> = {
  BUY: '#2e7d32',
  TRIAL: '#43a047',
  INTERESTED: '#66bb6a',
  SKEPTICAL: '#ef6c00',
  REJECT: '#c62828',
};

const Home: React.FC = () => {
  const c = useClaudeTokens();
  const [tab, setTab] = useState(0);
  const [url, setUrl] = useState('');
  const [text, setText] = useState('');
  const [file, setFile] = useState<File | null>(null);
  const [loading, setLoading] = useState(false);
  const [status, setStatus] = useState('');
  const [error, setError] = useState('');
  const [result, setResult] = useState<PanelResult | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const [keyOpen, setKeyOpen] = useState(false);
  const [keyInput, setKeyInput] = useState('');
  const [hasKey, setHasKey] = useState<boolean | null>(null);
  const [keyError, setKeyError] = useState('');

  useEffect(() => {
    fetch(PANEL_HAS_KEY).then(r => r.json()).then(d => setHasKey(!!d.has_key)).catch(() => setHasKey(false));
  }, []);

  async function saveKey() {
    setKeyError('');
    try {
      const res = await fetch(PANEL_SET_KEY, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ key: keyInput.trim() }),
      });
      if (!res.ok) {
        const e = await res.json().catch(() => ({ detail: 'Failed' }));
        throw new Error(e.detail || 'Failed');
      }
      setHasKey(true);
      setKeyOpen(false);
      setKeyInput('');
    } catch (e: any) {
      setKeyError(e.message);
    }
  }

  useEffect(() => {
    const w = window as any;
    if (w.OPENSWARM_APP?.register) {
      w.OPENSWARM_APP.register({
        rules: 'A GTM buyer panel. User submits a URL, file, or pasted copy; 13 synthetic B2B buyers react in parallel. UI shows interest %, top objections, rewritten pitch, and per-persona reactions.',
        controls: () => [
          { name: 'setUrl', args: { url: 'string' }, description: 'Set the URL input.' },
          { name: 'setText', args: { text: 'string' }, description: 'Set the pasted text input.' },
          { name: 'setTab', args: { tab: 'number' }, description: '0=URL, 1=File, 2=Paste' },
          { name: 'run', description: 'Run the panel on the current input.' },
          { name: 'reset', description: 'Clear results and return to input view.' },
        ],
        getState: () => ({ tab, url, textLen: text.length, hasFile: !!file, loading, hasResult: !!result, error }),
        invoke: (name: string, args: any = {}) => {
          if (name === 'setUrl') { setUrl(String(args.url ?? '')); return { ok: true }; }
          if (name === 'setText') { setText(String(args.text ?? '')); return { ok: true }; }
          if (name === 'setTab') { setTab(Number(args.tab) || 0); return { ok: true }; }
          if (name === 'run') { run(); return { ok: true }; }
          if (name === 'reset') { reset(); return { ok: true }; }
          throw `Unknown action: ${name}`;
        },
      });
    }
  }, [tab, url, text, file, loading, result, error]);

  async function run() {
    setError('');
    setResult(null);
    setLoading(true);
    setStatus('Reading source…');
    try {
      let res: Response;
      if (tab === 0) {
        if (!url.trim()) throw new Error('Enter a URL.');
        setStatus('Fetching URL, building brief, spawning 13 buyers in parallel…');
        res = await fetch(PANEL_RUN_URL, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ url: url.trim() }),
        });
      } else if (tab === 1) {
        if (!file) throw new Error('Pick a file.');
        setStatus(`Reading ${file.name}, building brief, spawning 13 buyers…`);
        const fd = new FormData();
        fd.append('file', file);
        res = await fetch(PANEL_RUN_FILE, { method: 'POST', body: fd });
      } else {
        if (!text.trim()) throw new Error('Paste some text.');
        setStatus('Building brief, spawning 13 buyers…');
        res = await fetch(PANEL_RUN_TEXT, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ text }),
        });
      }
      if (!res.ok) {
        const err = await res.json().catch(() => ({ detail: res.statusText }));
        throw new Error(err.detail || 'Request failed');
      }
      const data: PanelResult = await res.json();
      setResult(data);
      setStatus('');
    } catch (e: any) {
      setError(e?.message || 'Something went wrong.');
      setStatus('');
    } finally {
      setLoading(false);
    }
  }

  function reset() {
    setResult(null);
    setError('');
    setStatus('');
  }

  return (
    <Box sx={{ minHeight: '100vh', bgcolor: c.bg.page, color: c.text.primary, py: 4, px: { xs: 2, md: 5 } }}>
      <Box sx={{ maxWidth: 1200, mx: 'auto' }}>
        <Stack direction="row" alignItems="center" justifyContent="space-between" sx={{ mb: 3 }}>
          <Box>
            <Typography sx={{ fontSize: '1.75rem', fontWeight: 600, letterSpacing: '-0.02em' }}>
              GTM Buyer Panel
            </Typography>
            <Typography sx={{ color: c.text.tertiary, fontSize: '0.9rem', mt: 0.5 }}>
              Drop a URL, upload a doc, or paste copy. 13 synthetic B2B buyers react in parallel.
            </Typography>
          </Box>
          <Stack direction="row" spacing={1} alignItems="center">
            <Button
              startIcon={<VpnKeyIcon />}
              onClick={() => setKeyOpen(true)}
              variant="outlined"
              size="small"
              color={hasKey ? 'inherit' : 'warning'}
            >
              {hasKey ? 'Key set' : 'Set API key'}
            </Button>
            {result && (
              <Button startIcon={<RestartAltIcon />} onClick={reset} variant="outlined" size="small">
                New run
              </Button>
            )}
          </Stack>
        </Stack>

        <Dialog open={keyOpen} onClose={() => setKeyOpen(false)} fullWidth maxWidth="sm">
          <DialogTitle>Anthropic API key</DialogTitle>
          <DialogContent>
            <Typography sx={{ fontSize: '0.85rem', color: c.text.tertiary, mb: 2 }}>
              Paste your Anthropic API key (starts with <code>sk-ant-</code>). Kept in-memory on the local backend only; never leaves your machine except for calls to api.anthropic.com.
            </Typography>
            <TextField
              autoFocus
              fullWidth
              placeholder="sk-ant-api03-..."
              value={keyInput}
              onChange={(e) => setKeyInput(e.target.value)}
              type="password"
            />
            {keyError && <Alert severity="error" sx={{ mt: 2 }}>{keyError}</Alert>}
          </DialogContent>
          <DialogActions>
            <Button onClick={() => setKeyOpen(false)}>Cancel</Button>
            <Button onClick={saveKey} variant="contained" sx={{ bgcolor: c.accent.primary, '&:hover': { bgcolor: c.accent.hover } }}>Save</Button>
          </DialogActions>
        </Dialog>

        {!result && (
          <Box sx={{
            bgcolor: c.bg.surface,
            border: `1px solid ${c.border.subtle}`,
            borderRadius: 3,
            p: 3,
            boxShadow: c.shadow.sm,
          }}>
            <Tabs value={tab} onChange={(_, v) => setTab(v)} sx={{ mb: 3, minHeight: 40 }}>
              <Tab icon={<LinkIcon fontSize="small" />} iconPosition="start" label="URL" sx={{ minHeight: 40, textTransform: 'none' }} />
              <Tab icon={<UploadFileIcon fontSize="small" />} iconPosition="start" label="File" sx={{ minHeight: 40, textTransform: 'none' }} />
              <Tab icon={<NotesIcon fontSize="small" />} iconPosition="start" label="Paste" sx={{ minHeight: 40, textTransform: 'none' }} />
            </Tabs>

            {tab === 0 && (
              <TextField
                fullWidth
                placeholder="https://your-product.com"
                value={url}
                onChange={(e) => setUrl(e.target.value)}
                onKeyDown={(e) => { if (e.key === 'Enter' && !loading) run(); }}
                disabled={loading}
                autoFocus
              />
            )}

            {tab === 1 && (
              <Box
                onClick={() => !loading && fileRef.current?.click()}
                sx={{
                  border: `2px dashed ${c.border.medium}`,
                  borderRadius: 2,
                  p: 4,
                  textAlign: 'center',
                  cursor: loading ? 'not-allowed' : 'pointer',
                  bgcolor: c.bg.elevated,
                  '&:hover': { bgcolor: c.bg.secondary, borderColor: c.accent.primary },
                }}
              >
                <UploadFileIcon sx={{ fontSize: 32, color: c.text.tertiary, mb: 1 }} />
                <Typography sx={{ fontSize: '0.95rem' }}>
                  {file ? file.name : 'Click to upload a .txt, .md, or .pdf'}
                </Typography>
                <Typography sx={{ fontSize: '0.8rem', color: c.text.tertiary, mt: 0.5 }}>
                  Pitch deck, one-pager, product doc, whatever.
                </Typography>
                <input
                  ref={fileRef}
                  type="file"
                  accept=".txt,.md,.pdf,.csv,.json,.html"
                  style={{ display: 'none' }}
                  onChange={(e) => setFile(e.target.files?.[0] || null)}
                />
              </Box>
            )}

            {tab === 2 && (
              <TextField
                fullWidth
                multiline
                minRows={6}
                placeholder="Paste your hero copy, pitch, or product description…"
                value={text}
                onChange={(e) => setText(e.target.value)}
                disabled={loading}
              />
            )}

            <Stack direction="row" alignItems="center" sx={{ mt: 3 }} spacing={2}>
              <Button
                variant="contained"
                onClick={run}
                disabled={loading}
                sx={{
                  bgcolor: c.accent.primary,
                  '&:hover': { bgcolor: c.accent.hover },
                  textTransform: 'none',
                  px: 3,
                }}
              >
                {loading ? 'Running panel…' : 'Run the panel'}
              </Button>
              {loading && (
                <Stack direction="row" alignItems="center" spacing={1.5} sx={{ flex: 1 }}>
                  <CircularProgress size={16} sx={{ color: c.accent.primary }} />
                  <Typography sx={{ color: c.text.tertiary, fontSize: '0.85rem' }}>{status}</Typography>
                </Stack>
              )}
            </Stack>

            {loading && <LinearProgress sx={{ mt: 2, borderRadius: 1 }} />}
            {error && <Alert severity="error" sx={{ mt: 2 }}>{error}</Alert>}
          </Box>
        )}

        {result && <VerdictBoard result={result} />}
      </Box>
    </Box>
  );
};

const VerdictBoard: React.FC<{ result: PanelResult }> = ({ result }) => {
  const c = useClaudeTokens();
  const pct = result.interested_pct;
  const pctColor = pct >= 50 ? c.status.success : pct >= 25 ? '#ef6c00' : c.status.error;

  function copyPitch() {
    navigator.clipboard.writeText(result.rewritten_pitch).catch(() => {});
  }

  return (
    <Stack spacing={3}>
      <Box sx={{
        bgcolor: c.bg.surface,
        border: `1px solid ${c.border.subtle}`,
        borderRadius: 3,
        p: 3,
        boxShadow: c.shadow.md,
      }}>
        <Stack direction={{ xs: 'column', md: 'row' }} spacing={3} alignItems="center">
          <Box sx={{
            width: 140, height: 140, borderRadius: '50%',
            border: `6px solid ${pctColor}`,
            display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center',
            flexShrink: 0,
          }}>
            <Typography sx={{ fontSize: '2.5rem', fontWeight: 700, color: pctColor, lineHeight: 1 }}>
              {pct}%
            </Typography>
            <Typography sx={{ fontSize: '0.72rem', color: c.text.tertiary, mt: 0.5, textTransform: 'uppercase', letterSpacing: '0.05em' }}>
              interested
            </Typography>
          </Box>
          <Box sx={{ flex: 1 }}>
            <Typography sx={{ fontSize: '0.75rem', color: c.text.tertiary, textTransform: 'uppercase', letterSpacing: '0.08em', mb: 1 }}>
              One-line verdict
            </Typography>
            <Typography sx={{ fontSize: '1.15rem', fontWeight: 500, lineHeight: 1.4 }}>
              {result.one_line_verdict || '—'}
            </Typography>
          </Box>
        </Stack>
      </Box>

      <Box sx={{
        display: 'grid',
        gridTemplateColumns: { xs: '1fr', md: '1fr 1fr' },
        gap: 3,
      }}>
        <Lane
          title="Interested"
          count={result.lanes.interested.length}
          color={c.status.success}
          bg={c.status.successBg}
          items={result.lanes.interested.map(x => ({ label: x.persona, sub: x.verdict, quote: x.quote }))}
        />
        <Lane
          title="Dead"
          count={result.lanes.dead.length}
          color={c.status.error}
          bg={c.status.errorBg}
          items={result.lanes.dead.map(x => ({ label: x.persona, sub: x.verdict, quote: x.quote }))}
        />
      </Box>

      <Box sx={{
        bgcolor: c.bg.surface,
        border: `1px solid ${c.border.subtle}`,
        borderRadius: 3,
        p: 3,
      }}>
        <Typography sx={{ fontSize: '0.75rem', color: c.text.tertiary, textTransform: 'uppercase', letterSpacing: '0.08em', mb: 2 }}>
          Top objections
        </Typography>
        <Stack spacing={1.5}>
          {result.top_objections.length === 0 && (
            <Typography sx={{ color: c.text.tertiary, fontSize: '0.9rem' }}>None extracted.</Typography>
          )}
          {result.top_objections.map((o, i) => (
            <Stack key={i} direction="row" alignItems="center" spacing={2}>
              <Chip label={`${o.count}×`} size="small" sx={{ bgcolor: c.bg.secondary, fontWeight: 600, minWidth: 44 }} />
              <Box sx={{ flex: 1 }}>
                <Typography sx={{ fontSize: '0.95rem', fontWeight: 500 }}>{o.objection}</Typography>
                <Typography sx={{ fontSize: '0.78rem', color: c.text.tertiary, mt: 0.25 }}>
                  {(o.personas || []).join(' · ')}
                </Typography>
              </Box>
            </Stack>
          ))}
        </Stack>
      </Box>

      <Box sx={{
        bgcolor: c.bg.elevated,
        border: `1px solid ${c.accent.primary}`,
        borderRadius: 3,
        p: 3,
      }}>
        <Stack direction="row" justifyContent="space-between" alignItems="center" sx={{ mb: 1.5 }}>
          <Typography sx={{ fontSize: '0.75rem', color: c.accent.primary, textTransform: 'uppercase', letterSpacing: '0.08em', fontWeight: 600 }}>
            Rewritten pitch (v2)
          </Typography>
          <IconButton size="small" onClick={copyPitch} title="Copy">
            <ContentCopyIcon fontSize="small" />
          </IconButton>
        </Stack>
        <Typography sx={{ fontSize: '1rem', lineHeight: 1.55, whiteSpace: 'pre-wrap' }}>
          {result.rewritten_pitch || '—'}
        </Typography>
      </Box>

      <Box sx={{
        bgcolor: c.bg.surface,
        border: `1px solid ${c.border.subtle}`,
        borderRadius: 3,
        p: 3,
      }}>
        <Typography sx={{ fontSize: '0.75rem', color: c.text.tertiary, textTransform: 'uppercase', letterSpacing: '0.08em', mb: 2 }}>
          Every reaction
        </Typography>
        <Box sx={{ display: 'grid', gridTemplateColumns: { xs: '1fr', md: '1fr 1fr' }, gap: 2 }}>
          {result.reactions.map((r, i) => (
            <Box key={i} sx={{
              border: `1px solid ${c.border.subtle}`,
              borderLeft: `4px solid ${VERDICT_COLORS[r.verdict] || c.text.tertiary}`,
              borderRadius: 2,
              p: 2,
              bgcolor: c.bg.elevated,
            }}>
              <Stack direction="row" justifyContent="space-between" alignItems="center" sx={{ mb: 0.5 }}>
                <Typography sx={{ fontSize: '0.9rem', fontWeight: 600 }}>{r.persona}</Typography>
                <Chip
                  label={r.verdict}
                  size="small"
                  sx={{ bgcolor: VERDICT_COLORS[r.verdict] || c.text.tertiary, color: '#fff', fontWeight: 600, fontSize: '0.7rem', height: 20 }}
                />
              </Stack>
              <Typography sx={{ fontSize: '0.85rem', fontStyle: 'italic', color: c.text.secondary, mb: 1 }}>
                "{r.quote}"
              </Typography>
              <Typography sx={{ fontSize: '0.8rem', color: c.text.tertiary }}>
                <b>Objection:</b> {r.objection}
              </Typography>
              <Typography sx={{ fontSize: '0.8rem', color: c.text.tertiary, mt: 0.5 }}>
                <b>Fix:</b> {r.fix}
              </Typography>
              <Typography sx={{ fontSize: '0.72rem', color: c.text.muted, mt: 0.75 }}>
                Confidence: {r.confidence}/10
              </Typography>
            </Box>
          ))}
        </Box>
      </Box>

      <Divider />
      <Box sx={{ bgcolor: c.bg.surface, border: `1px solid ${c.border.subtle}`, borderRadius: 3, p: 3 }}>
        <Typography sx={{ fontSize: '0.75rem', color: c.text.tertiary, textTransform: 'uppercase', letterSpacing: '0.08em', mb: 1.5 }}>
          Product brief (what the panel reacted to)
        </Typography>
        <Typography sx={{ fontSize: '0.85rem', color: c.text.secondary, whiteSpace: 'pre-wrap', fontFamily: c.font.mono }}>
          {result.brief}
        </Typography>
      </Box>
    </Stack>
  );
};

const Lane: React.FC<{
  title: string;
  count: number;
  color: string;
  bg: string;
  items: { label: string; sub: string; quote: string }[];
}> = ({ title, count, color, bg, items }) => {
  const c = useClaudeTokens();
  return (
    <Box sx={{
      bgcolor: c.bg.surface,
      border: `1px solid ${c.border.subtle}`,
      borderRadius: 3,
      overflow: 'hidden',
    }}>
      <Stack direction="row" alignItems="center" justifyContent="space-between"
        sx={{ p: 2, bgcolor: bg, borderBottom: `1px solid ${c.border.subtle}` }}>
        <Typography sx={{ fontWeight: 600, color, fontSize: '0.9rem', textTransform: 'uppercase', letterSpacing: '0.06em' }}>
          {title}
        </Typography>
        <Chip label={count} size="small" sx={{ bgcolor: color, color: '#fff', fontWeight: 600, minWidth: 28 }} />
      </Stack>
      <Stack spacing={1} sx={{ p: 2 }}>
        {items.length === 0 && (
          <Typography sx={{ color: c.text.tertiary, fontSize: '0.85rem', textAlign: 'center', py: 2 }}>
            (empty)
          </Typography>
        )}
        {items.map((it, i) => (
          <Box key={i} sx={{ p: 1.5, borderRadius: 1.5, bgcolor: c.bg.elevated }}>
            <Stack direction="row" alignItems="center" justifyContent="space-between">
              <Typography sx={{ fontSize: '0.88rem', fontWeight: 500 }}>{it.label}</Typography>
              <Typography sx={{ fontSize: '0.7rem', color: c.text.tertiary, fontWeight: 600 }}>{it.sub}</Typography>
            </Stack>
            <Typography sx={{ fontSize: '0.8rem', color: c.text.secondary, mt: 0.5, fontStyle: 'italic' }}>
              "{it.quote}"
            </Typography>
          </Box>
        ))}
      </Stack>
    </Box>
  );
};

export default Home;
