/**
 * Quick API-key dialog (hiker-style access elevation).
 *
 * Anyone can open the ladder as a viewer; typing a valid key here elevates
 * the session to user or admin. The key is verified against /api/auth/verify
 * before it is stored, so a typo never silently degrades the session to
 * view-only. Stored keys expire after the userSettingsStorage TTL and can be
 * replaced or removed here without opening the full Settings dialog.
 */
import { useState } from 'react';
import { loadUserSettings, saveUserSettings, normalizeServerUrl, API_KEY_TTL_MS } from '../services/userSettingsStorage';
import { verifyApiKey } from '../utils/authCheck';
import { extractProjectNameFromPath } from '../utils/mode';

interface ApiKeyDialogProps {
  onClose: () => void;
}

/** Best-effort "which server do my writes go to" for display/verification. */
function resolveTargetServer(): string {
  const settings = loadUserSettings();
  if (settings.server) return settings.server;
  const project = extractProjectNameFromPath(window.location.pathname);
  if (project) return `https://${project}.${window.location.hostname}`;
  return window.location.origin;
}

function roleLabel(): string {
  const settings = loadUserSettings();
  if (!settings.apiKey) return 'No key stored — view-only access';
  const ageDays = settings.apiKeyTs ? Math.floor((Date.now() - settings.apiKeyTs) / 86400000) : null;
  const role = settings.apiKeyRole === 'admin' ? 'Admin key' : settings.apiKeyRole === 'user' ? 'User key' : 'Key stored';
  return `${role} stored${ageDays !== null ? ` (${ageDays}d ago)` : ''} — expires after ${Math.round(API_KEY_TTL_MS / 86400000)} days`;
}

export default function ApiKeyDialog({ onClose }: ApiKeyDialogProps) {
  const settings = loadUserSettings();
  const targetServer = resolveTargetServer();
  const [keyInput, setKeyInput] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const handleSave = async () => {
    const key = keyInput.trim();
    if (!key) {
      setError('Enter an API key, or use "Remove stored key".');
      return;
    }
    setBusy(true);
    setError('');
    const role = await verifyApiKey(targetServer, key);
    setBusy(false);
    if (!role) {
      setError('That key was rejected (or the server is unreachable). Nothing was saved.');
      return;
    }
    saveUserSettings({ ...settings, server: settings.server || normalizeServerUrl(targetServer), apiKey: key, apiKeyRole: role });
    window.location.reload();
  };

  const handleRemove = () => {
    saveUserSettings({ ...settings, apiKey: '', apiKeyRole: '', apiKeyTs: 0 });
    window.location.reload();
  };

  return (
    <div
      style={{
        position: 'fixed',
        inset: 0,
        backgroundColor: 'rgba(0,0,0,0.5)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        zIndex: 1000,
      }}
      onClick={onClose}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        style={{
          backgroundColor: 'white',
          borderRadius: '0.5rem',
          padding: '1.5rem',
          maxWidth: '26rem',
          width: '90%',
          boxShadow: '0 10px 25px rgba(0,0,0,0.2)',
        }}
      >
        <h2 style={{ margin: '0 0 0.5rem', fontSize: '1.125rem' }}>API Key</h2>
        <p style={{ margin: '0 0 0.75rem', fontSize: '0.85rem', color: '#374151' }}>
          {roleLabel()}
        </p>
        <p style={{ margin: '0 0 1rem', fontSize: '0.8rem', color: '#6b7280' }}>
          Key will be verified against <strong>{targetServer}</strong>. Viewers can browse and print; a key is required to edit.
        </p>
        <input
          type="password"
          value={keyInput}
          onChange={(e) => setKeyInput(e.target.value)}
          onKeyDown={(e) => { if (e.key === 'Enter' && !busy) void handleSave(); }}
          placeholder={settings.apiKey ? 'New API key…' : 'API key…'}
          autoFocus
          style={{
            width: '100%',
            boxSizing: 'border-box',
            padding: '0.5rem 0.75rem',
            border: '1px solid #d1d5db',
            borderRadius: '0.375rem',
            fontSize: '0.9rem',
            marginBottom: '0.75rem',
          }}
        />
        {error && (
          <p style={{ margin: '0 0 0.75rem', fontSize: '0.8rem', color: '#b91c1c' }}>{error}</p>
        )}
        <div style={{ display: 'flex', gap: '0.5rem', justifyContent: 'flex-end', flexWrap: 'wrap' }}>
          {settings.apiKey && (
            <button
              onClick={handleRemove}
              style={{
                padding: '0.5rem 0.9rem',
                border: '1px solid #d1d5db',
                borderRadius: '0.375rem',
                backgroundColor: 'white',
                color: '#b91c1c',
                cursor: 'pointer',
                fontSize: '0.85rem',
              }}
            >
              Remove stored key
            </button>
          )}
          <button
            onClick={onClose}
            style={{
              padding: '0.5rem 0.9rem',
              border: '1px solid #d1d5db',
              borderRadius: '0.375rem',
              backgroundColor: 'white',
              color: '#374151',
              cursor: 'pointer',
              fontSize: '0.85rem',
            }}
          >
            Continue as viewer
          </button>
          <button
            onClick={() => void handleSave()}
            disabled={busy}
            style={{
              padding: '0.5rem 0.9rem',
              border: 'none',
              borderRadius: '0.375rem',
              backgroundColor: '#2563eb',
              color: 'white',
              cursor: busy ? 'wait' : 'pointer',
              fontSize: '0.85rem',
              fontWeight: 600,
            }}
          >
            {busy ? 'Verifying…' : 'Verify & save'}
          </button>
        </div>
      </div>
    </div>
  );
}
