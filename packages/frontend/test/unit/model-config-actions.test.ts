import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

import { showsKeyEditor } from '@/components/settings/ApiKeyItem';
import { parsePortDraft } from '@/components/settings/ConnectionSection';
import { timeoutChangeMs } from '@/components/settings/OnlineAccountFields';
import { PasswordInput } from '@/components/ui/password-input';

describe('the key row', () => {
  it('masks the API key without requesting saved login credentials', () => {
    const html = renderToStaticMarkup(
      createElement(PasswordInput, {
        id: 'ot-api-key',
        ariaLabel: 'API key',
        value: '',
        onValueChange: vi.fn(),
      }),
    );
    expect(html).toContain('type="password"');
    expect(html).toMatch(/autocomplete="off"/i);
    expect(html).toContain('id="ot-api-key"');
  });

  it('shows a field only while a key is actually being entered', () => {
    // Nothing stored: there is something to type.
    expect(showsKeyEditor(false, false)).toBe(true);
    // Stored and untouched: a summary, never an empty box dressed up as a value.
    expect(showsKeyEditor(true, false)).toBe(false);
  });

  it('shows the field again when the stored key is being replaced', () => {
    expect(showsKeyEditor(true, true)).toBe(true);
  });
});

describe('the proxy port input', () => {
  it('allows a retry after retyping the saved port but skips untouched fields', () => {
    expect(parsePortDraft(null)).toBeNull();
    expect(parsePortDraft('6789')).toBe(6789);
  });

  it('only accepts complete decimal ports in the supported range', () => {
    for (const draft of ['', '0', '678', '1023', '65536', '6789.1', '6789x', '1e4']) {
      expect(parsePortDraft(draft)).toBeNull();
    }
    expect(parsePortDraft('1024')).toBe(1024);
    expect(parsePortDraft('65535')).toBe(65535);
  });
});

describe('the decision timeout input', () => {
  it('converts seconds to whole milliseconds within the service limits', () => {
    expect(timeoutChangeMs('0.2', 1500)).toBe(500);
    expect(timeoutChangeMs('-1', 1500)).toBe(500);
    expect(timeoutChangeMs('9', 1500)).toBe(3000);
    expect(timeoutChangeMs('0.5', 1500)).toBe(500);
    expect(timeoutChangeMs('3', 1500)).toBe(3000);
    expect(timeoutChangeMs('1.2516', 1500)).toBe(1252);
  });

  it('preserves millisecond precision on blur and skips unchanged or invalid drafts', () => {
    for (const draft of [null, '', '  ', 'abc', '1.5s', '1.25', '1.2501']) {
      expect(timeoutChangeMs(draft, 1250)).toBeNull();
    }
    expect(timeoutChangeMs('9', 3000)).toBeNull();
    expect(timeoutChangeMs('1.25', 1500)).toBe(1250);
  });
});
