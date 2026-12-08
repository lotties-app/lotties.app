import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { ApiClientContext } from '../api/ApiClientContext';
import { ApiError } from '../api/ApiError';
import { AuthContext } from '../auth/AuthContext';
import { I18nProvider } from '../i18n/I18nProvider';
import { AppThemeProvider } from '../theme/AppThemeProvider';
import { fakeApi, type ApiCall } from '../test/fakeApi';
import { fakeAuth } from '../test/fakeAuth';
import { testQueryClient } from '../test/renderApp';
import VoicePhrasesAdminPage from './VoicePhrasesAdminPage';
import { fakeVoicePhrasesServer, type FakeVoicePhrasesOptions } from './voicePhrasesTestKit';

/*
 * The voice phrases admin screen (docs/design/53-voice-synonym-catalog.md section 6) over the in-memory admin API:
 * access, the draft, add / edit / remove with the server's errors, the try box, publish with both checks and the 409 /
 * 422 answers, and the history with republish and turn-off.
 */

interface Setup extends FakeVoicePhrasesOptions {
  /** Answers a call before the fake server (return undefined to let it answer). */
  before?: (call: ApiCall) => unknown;
}

function renderAdmin({ before, ...options }: Setup = {}) {
  const server = fakeVoicePhrasesServer(options);
  const fake = fakeApi((call) => before?.(call) ?? server.handler(call));
  render(
    <I18nProvider>
      <AppThemeProvider>
        <AuthContext value={fakeAuth()}>
          <ApiClientContext value={fake.api}>
            <QueryClientProvider client={testQueryClient()}>
              <MemoryRouter initialEntries={['/admin/voice-phrases']}>
                <Routes>
                  <Route path="/admin/voice-phrases" element={<VoicePhrasesAdminPage />} />
                  <Route path="/hub" element={<p>Hub page</p>} />
                </Routes>
              </MemoryRouter>
            </QueryClientProvider>
          </ApiClientContext>
        </AuthContext>
      </AppThemeProvider>
    </I18nProvider>,
  );
  return { server, fake };
}

let wordLists: Record<string, string> = {};
const fetchMock = vi.fn(async (path: string) => {
  const list = Object.entries(wordLists).find(([lang]) => path.includes(lang))?.[1];
  return list === undefined
    ? new Response('not found', { status: 404 })
    : new Response(list, { status: 200, headers: { 'Content-Type': 'text/plain' } });
});

beforeEach(() => {
  wordLists = {};
  vi.stubGlobal('fetch', fetchMock);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  delete (globalThis as { Capacitor?: unknown }).Capacitor;
});

const draftReady = () => screen.findByRole('heading', { name: /^Draft/, level: 2 });
const tab = (name: string) => fireEvent.click(screen.getByRole('tab', { name }));
const status = () => screen.getByTestId('voice-phrases-live').textContent ?? '';

async function choose(label: string, option: string) {
  fireEvent.mouseDown(screen.getByRole('combobox', { name: label }));
  fireEvent.click(await screen.findByRole('option', { name: option }));
}

describe('access from GET /voice-phrases/admin/me', () => {
  it.each([
    ['without the voice admin role (403)', 'forbidden'],
    ['while the feature is off (404)', 'disabled'],
  ] as const)('says it is not available %s and loads nothing', async (_, access) => {
    const { fake } = renderAdmin({ access });
    expect(
      await screen.findByText('The voice phrases are not available for your account.'),
    ).toBeTruthy();
    expect(fake.calls.map((c) => c.path)).toEqual(['/api/v1/voice-phrases/admin/me']);
    expect(fake.calls[0].skipUnauthorizedHandler).toBe(true);
  });

  it('needs a connection', async () => {
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    const { fake } = renderAdmin();
    expect(await screen.findByText('Needs a connection')).toBeTruthy();
    expect(fake.calls).toHaveLength(0);
  });

  it('is not in the native app', async () => {
    (globalThis as { Capacitor?: unknown }).Capacitor = { isNativePlatform: () => true };
    renderAdmin();
    expect(await screen.findByText('Hub page')).toBeTruthy();
  });
});

describe('the draft', () => {
  it('lists the phrases of one language grouped by command, with their state', async () => {
    renderAdmin();
    await draftReady();
    const row = await screen.findByTestId('phrase-0b9c0000-0000-4000-8000-000000000001');
    expect(row.textContent).toContain('fralda de caca');
    expect(row.textContent).toContain('Diaper · Dirty');
    expect(row.textContent).toContain('Published');
    expect(row.textContent).toContain('Asks “yes” first');
    expect(screen.getByRole('heading', { name: 'Diaper', level: 3 })).toBeTruthy();
    expect(screen.queryByText('stinky nappy')).toBeNull();
    fireEvent.click(screen.getByRole('radio', { name: 'English' }));
    expect(await screen.findByText('stinky nappy')).toBeTruthy();
  });

  it('adds a phrase with its variants, one entry each, with the command chosen', async () => {
    const { server } = renderAdmin();
    await draftReady();
    fireEvent.click(screen.getByRole('button', { name: 'Add a phrase' }));
    const dialog = await screen.findByRole('dialog', { name: /Add a phrase/ });
    expect(within(dialog).getByText(/Phrases are public/)).toBeTruthy();
    fireEvent.change(within(dialog).getByRole('textbox', { name: 'Phrase' }), {
      target: { value: '  ela  dormiu no berço ' },
    });
    await choose('Command', 'Fell asleep');
    fireEvent.change(within(dialog).getByRole('textbox', { name: 'Variants' }), {
      target: { value: 'nanou no berço\n\n' },
    });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    const added = server.entries().filter((e) => e.state === 'new');
    expect(added.map((e) => [e.phrase, e.intent, e.slots, e.trusted])).toEqual([
      ['ela dormiu no berço', 'sleep_start', {}, false],
      ['nanou no berço', 'sleep_start', {}, false],
    ]);
    expect(status()).toContain('Added “ela dormiu no berço”');
    expect(await screen.findByText('nanou no berço')).toBeTruthy();
  });

  it('shows a refused phrase by class and keeps the dialog open', async () => {
    renderAdmin();
    await draftReady();
    fireEvent.click(screen.getByRole('button', { name: 'Add a phrase' }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.change(within(dialog).getByRole('textbox', { name: 'Phrase' }), {
      target: { value: 'dei o remédio' },
    });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save' }));
    expect((await within(dialog).findByRole('alert')).textContent).toContain(
      'Refused: contains a medicine or dose word.',
    );
    expect(screen.getByRole('dialog')).toBeTruthy();
  });

  it('offers trust only on a published phrase, and saves it', async () => {
    const { server } = renderAdmin();
    await draftReady();
    fireEvent.click(screen.getByRole('button', { name: 'Edit “fralda de caca”' }));
    const dialog = await screen.findByRole('dialog', { name: /Edit a phrase/ });
    const trusted = within(dialog).getByRole('switch', { name: 'Trusted' });
    expect((trusted as HTMLInputElement).disabled).toBe(false);
    fireEvent.click(trusted);
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(server.entries()[0].trusted).toBe(true);
    expect(await screen.findByText('Trusted')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Add a phrase' }));
    const add = await screen.findByRole('dialog', { name: /Add a phrase/ });
    expect(within(add).queryByRole('switch', { name: 'Trusted' })).toBeNull();
  });

  it('saves a new wording of a trusted phrase untrusted, and says so', async () => {
    const { server } = renderAdmin({
      published: [
        {
          id: '0b9c0000-0000-4000-8000-000000000001',
          language: 'pt-BR',
          phrase: 'fralda de caca',
          intent: 'diaper',
          slots: { diaper: 'dirty' },
          trusted: true,
        },
      ],
    });
    await draftReady();
    fireEvent.click(screen.getByRole('button', { name: 'Edit “fralda de caca”' }));
    const dialog = await screen.findByRole('dialog', { name: /Edit a phrase/ });
    expect(
      (within(dialog).getByRole('switch', { name: 'Trusted' }) as HTMLInputElement).checked,
    ).toBe(true);
    fireEvent.change(within(dialog).getByRole('textbox', { name: 'Phrase' }), {
      target: { value: 'fralda de cacazinha' },
    });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(server.entries()[0]).toMatchObject({ phrase: 'fralda de cacazinha', trusted: false });
    expect(status()).toContain('as not trusted');
  });

  it('keeps a trusted phrase trusted when only the trust switch is left as it is', async () => {
    const { server } = renderAdmin({
      published: [
        {
          id: '0b9c0000-0000-4000-8000-000000000001',
          language: 'pt-BR',
          phrase: 'fralda de caca',
          intent: 'diaper',
          slots: { diaper: 'dirty' },
          trusted: true,
        },
      ],
    });
    await draftReady();
    fireEvent.click(screen.getByRole('button', { name: 'Edit “fralda de caca”' }));
    const dialog = await screen.findByRole('dialog', { name: /Edit a phrase/ });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(server.entries()[0].trusted).toBe(true);
    expect(status()).toContain('Saved “fralda de caca”');
    expect(status()).not.toContain('not trusted');
  });

  it('says to wait when the server limits the requests (429)', async () => {
    renderAdmin({
      before: (call) => {
        if (call.method === 'POST' && call.path.endsWith('/entries')) {
          throw new ApiError(429, { code: 'rate_limited' });
        }
        return undefined;
      },
    });
    await draftReady();
    fireEvent.click(screen.getByRole('button', { name: 'Add a phrase' }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.change(within(dialog).getByRole('textbox', { name: 'Phrase' }), {
      target: { value: 'nanou no berço' },
    });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save' }));
    expect((await within(dialog).findByRole('alert')).textContent).toContain(
      'Too many changes in a short time',
    );
  });

  it('says so when someone changed the phrase meanwhile (409)', async () => {
    renderAdmin({
      before: (call) => {
        if (call.method === 'PUT') {
          throw new ApiError(409, {
            code: 'voice_phrase_entry_version_mismatch',
            currentVersion: 2,
          });
        }
        return undefined;
      },
    });
    await draftReady();
    fireEvent.click(screen.getByRole('button', { name: 'Edit “fralda de caca”' }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save' }));
    expect((await screen.findByRole('alert')).textContent).toContain(
      'Someone changed this phrase meanwhile',
    );
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('removes a phrase, listed as removed at the next publish', async () => {
    const { fake } = renderAdmin();
    await draftReady();
    fireEvent.click(screen.getByRole('button', { name: 'Remove “fralda de caca”' }));
    expect(
      await screen.findByRole('heading', { name: 'Removed at the next publish' }),
    ).toBeTruthy();
    const remove = fake.calls.find((c) => c.method === 'DELETE');
    expect(remove?.headers?.['If-Match']).toBe('"1"');
  });

  it('marks a phrase this build would drop, with the reason', async () => {
    renderAdmin({
      published: [
        {
          id: 'side',
          language: 'pt-BR',
          phrase: 'lado esquerdo',
          intent: 'nursing_start',
          slots: { side: 'left' },
          trusted: false,
        },
      ],
    });
    await draftReady();
    expect(
      await screen.findByText(
        /Phones of this app version would drop it: the app already refuses it on purpose/,
      ),
    ).toBeTruthy();
  });

  it('warns about words the speech model lacks, and says when it could not check', async () => {
    wordLists = { 'vosk-model-small-pt': 'de\nfralda\n' };
    renderAdmin();
    await draftReady();
    expect(await screen.findByText('Not in the speech model: caca')).toBeTruthy();
    tab('Publish');
    expect(
      await screen.findByText(
        /Vocabulary not checked for English: the speech model's word list is not on this site/,
      ),
    ).toBeTruthy();
    expect(fetchMock.mock.calls.map(([path]) => path)).toEqual(
      expect.arrayContaining([
        expect.stringMatching(/\/models\/wake\/vosk-model-small-pt-0\.3-[0-9a-f]{12}\.words\.txt$/),
      ]),
    );
  });
});

describe('try this phrase', () => {
  it('shows what the parser does, and which draft phrase read the words, without sending them', async () => {
    const { fake } = renderAdmin();
    await draftReady();
    tab('Try');
    const callsBefore = fake.calls.length;
    fireEvent.change(screen.getByRole('textbox', { name: 'Sentence' }), {
      target: { value: 'lotties fralda de caca' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Try' }));
    const result = await screen.findByTestId('try-result');
    expect(result.textContent).toContain('Asks “yes” first, then logs: Diaper, dirty');
    expect(result.textContent).toContain('a phrase added recently, not trusted yet');
    expect(result.textContent).toContain('Read by the draft phrase “fralda de caca”.');

    fireEvent.click(screen.getByRole('radio', { name: 'Tap and speak' }));
    fireEvent.change(screen.getByRole('textbox', { name: 'Sentence' }), {
      target: { value: 'fralda de xixi' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Try' }));
    await waitFor(() =>
      expect(screen.getByTestId('try-result').textContent).toContain('Logs at once: Diaper, wet'),
    );
    expect(screen.getByTestId('try-result').textContent).toContain('Read by the built-in parser.');
    expect(fake.calls.length).toBe(callsBefore);
  });
});

describe('publish', () => {
  async function openPublish(setup: Setup = {}) {
    const rendered = renderAdmin(setup);
    await draftReady();
    fireEvent.click(screen.getByRole('button', { name: 'Remove “fralda de caca”' }));
    await screen.findByRole('heading', { name: 'Removed at the next publish' });
    tab('Publish');
    await screen.findByText('Changes: 0 new, 0 changed, 1 removed.');
    return rendered;
  }

  const publishButton = () => screen.getByRole('button', { name: 'Publish' }) as HTMLButtonElement;

  it('needs the browser and the server check, then publishes with the report', async () => {
    const { fake } = await openPublish();
    expect(await screen.findByText("Every phrase passes this app version's checks.")).toBeTruthy();
    expect(screen.getByText(/go to every family's phone|reach every family's phone/)).toBeTruthy();
    expect(publishButton().disabled).toBe(true);
    expect(screen.getByText('Run the server check before publishing.')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Run the server check' }));
    expect(await screen.findByText(/The server's checks pass/)).toBeTruthy();
    await waitFor(() => expect(publishButton().disabled).toBe(false));
    fireEvent.click(publishButton());
    await waitFor(() => expect(status()).toContain('Version 2 published.'));
    const publish = fake.calls.find((c) => c.path.endsWith('/publish'));
    expect(publish?.body).toMatchObject({
      draftSha256: expect.any(String),
      browserCheck: { ok: true, bundle: expect.stringMatching(/^web-/) },
    });
    expect(await screen.findByText('The draft is the same as the current version.')).toBeTruthy();
  });

  it('reloads and says so when the draft changed meanwhile (409)', async () => {
    const { server } = await openPublish();
    fireEvent.click(screen.getByRole('button', { name: 'Run the server check' }));
    await screen.findByText(/The server's checks pass/);
    server.touchDraft();
    fireEvent.click(publishButton());
    expect((await screen.findByRole('alert')).textContent).toContain(
      'The draft changed since it was checked',
    );
    await waitFor(() => expect(publishButton().disabled).toBe(true));
  });

  it('lists the problems when the server refuses the publish (422)', async () => {
    await openPublish({
      before: (call) => {
        if (call.path.endsWith('/publish')) {
          throw new ApiError(422, {
            code: 'voice_phrase_check_failed',
            problems: [
              { entryId: null, language: null, problem: 'limit_document', conflictsWith: null },
            ],
          });
        }
        return undefined;
      },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Run the server check' }));
    await screen.findByText(/The server's checks pass/);
    await waitFor(() => expect(publishButton().disabled).toBe(false));
    fireEvent.click(publishButton());
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain("The server's checks failed");
    expect(alert.textContent).toContain('the published list would be too large');
  });

  it('shows the server check problems and keeps publish off', async () => {
    const { server } = renderAdmin();
    await draftReady();
    // A duplicate behind the screen's back: the fake server's own check finds it.
    server.entries().push({ ...server.entries()[0], id: 'twin', state: 'new' });
    tab('Publish');
    fireEvent.click(await screen.findByRole('button', { name: 'Run the server check' }));
    expect(await screen.findByText('The server found 2 problems.')).toBeTruthy();
    expect(screen.getByTestId('server-problems').textContent).toContain(
      'repeats another phrase of the list',
    );
  });

  it('resets the draft after a confirmation', async () => {
    await openPublish();
    fireEvent.click(screen.getByRole('button', { name: 'Reset the draft' }));
    const dialog = await screen.findByRole('dialog', { name: 'Reset the draft?' });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Reset the draft' }));
    await waitFor(() => expect(status()).toContain('The draft is back to version 1.'));
    expect(await screen.findByText('The draft is the same as the current version.')).toBeTruthy();
  });
});

describe('history', () => {
  it('lists the versions and the changes, republishes one and turns every phrase off', async () => {
    const { fake } = renderAdmin();
    await draftReady();
    tab('History');
    const v1 = await screen.findByTestId('version-1');
    expect(v1.textContent).toContain('Current');
    expect(v1.textContent).toContain('2 phrases');
    expect(await screen.findByText('Published version 1')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Turn all phrases off' }));
    const dialog = await screen.findByRole('dialog', { name: 'Turn all phrases off?' });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Turn all phrases off' }));
    await waitFor(() => expect(status()).toContain('Version 2 published.'));
    expect(fake.calls.some((c) => c.path.endsWith('/versions/0/republish'))).toBe(true);
    const v2 = await screen.findByTestId('version-2');
    expect(v2.textContent).toContain('0 phrases');
    expect(v2.textContent).toContain('republished from version 0');

    fireEvent.click(screen.getByRole('button', { name: 'Republish version 1' }));
    const again = await screen.findByRole('dialog', { name: 'Republish version 1?' });
    fireEvent.click(within(again).getByRole('button', { name: 'Republish' }));
    await waitFor(() => expect(status()).toContain('Version 3 published.'));
  });

  it('says when nothing was published yet', async () => {
    renderAdmin({ published: [] });
    await draftReady();
    tab('History');
    expect(
      await screen.findByText('Nothing published yet: phones use the built-in commands only.'),
    ).toBeTruthy();
  });
});

describe('the built-in phrases', () => {
  const builtIn = () => screen.getByTestId('builtin-phrases');
  const group = (name: string | RegExp) => within(builtIn()).getByRole('button', { name });

  it('explains them and lists them read only, by command, collapsed, with a count', async () => {
    renderAdmin({ published: [] });
    await draftReady();
    expect(screen.getByText('No phrases in this language yet.')).toBeTruthy();
    expect(
      screen.getByText(/The built-in phrases always work and cannot be changed or removed/),
    ).toBeTruthy();
    expect(screen.getByRole('heading', { name: /^Built-in/, level: 2 })).toBeTruthy();
    const dirty = group(/^Built-in, cannot be changed Diaper · Dirty \d+ phrases$/);
    expect(dirty.getAttribute('aria-expanded')).toBe('false');
    expect(within(builtIn()).queryByText('fralda de cocô')).toBeNull();
    fireEvent.click(dirty);
    expect(dirty.getAttribute('aria-expanded')).toBe('true');
    expect(within(builtIn()).getByText('fralda de cocô')).toBeTruthy();
    // Nothing to edit, remove or trust: the only buttons are the groups and "Add a phrase".
    const buttons = within(builtIn()).getAllByRole('button');
    expect(
      buttons.every(
        (b) =>
          b.hasAttribute('aria-expanded') ||
          /^Add a phrase for /.test(b.getAttribute('aria-label') ?? ''),
      ),
    ).toBe(true);
    expect(within(builtIn()).queryAllByRole('checkbox')).toHaveLength(0);
    expect(within(builtIn()).queryAllByRole('switch')).toHaveLength(0);
    expect(within(builtIn()).queryByRole('button', { name: /Edit|Remove|Trust/ })).toBeNull();
  });

  it('shows the bottle with its amount as {amount}, per language', async () => {
    renderAdmin({ published: [] });
    await draftReady();
    fireEvent.click(group(/Bottle · Not said \d/));
    expect(within(builtIn()).getByText('mamadeira de {amount} ml')).toBeTruthy();
    fireEvent.click(screen.getByRole('radio', { name: 'English' }));
    fireEvent.click(await within(builtIn()).findByRole('button', { name: /Bottle · Not said \d/ }));
    expect(within(builtIn()).getByText('bottle of {amount} ml')).toBeTruthy();
    expect(within(builtIn()).queryByText('mamadeira de {amount} ml')).toBeNull();
  });

  it('searches the added and the built-in phrases, accents aside', async () => {
    renderAdmin();
    await draftReady();
    const search = screen.getByRole('searchbox', { name: 'Search phrases' });
    fireEvent.change(search, { target: { value: 'COCO' } });
    // Groups open while searching and keep only the matching phrases.
    expect(within(builtIn()).getByText('fralda de cocô')).toBeTruthy();
    expect(within(builtIn()).queryByText('fralda de xixi')).toBeNull();
    expect(within(builtIn()).queryByRole('button', { name: /Bottle/ })).toBeNull();
    expect(screen.queryByText('fralda de caca')).toBeNull();
    expect(screen.getByText('None of your phrases matches the search.')).toBeTruthy();

    fireEvent.change(search, { target: { value: 'caca' } });
    expect(screen.getByText('fralda de caca')).toBeTruthy();
    expect(screen.getByText('No built-in phrase matches the search.')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Clear the search' }));
    expect(screen.getByText('fralda de caca')).toBeTruthy();
    expect(group(/Diaper · Dirty \d/).getAttribute('aria-expanded')).toBe('false');
  });

  it('opens the add dialog with the group command and values chosen', async () => {
    const { server } = renderAdmin({ published: [] });
    await draftReady();
    fireEvent.click(group(/Pause · Sleep \d/));
    fireEvent.click(
      within(builtIn()).getByRole('button', { name: 'Add a phrase for Pause · Sleep' }),
    );
    const dialog = await screen.findByRole('dialog', { name: /Add a phrase/ });
    expect(within(dialog).getByRole('combobox', { name: 'Command' }).textContent).toBe('Pause');
    expect(within(dialog).getByRole('combobox', { name: 'What' }).textContent).toBe('Sleep');
    fireEvent.change(within(dialog).getByRole('textbox', { name: 'Phrase' }), {
      target: { value: 'segura a soneca' },
    });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(server.entries().map((e) => [e.phrase, e.intent, e.slots])).toEqual([
      ['segura a soneca', 'pause', { target: 'sleep' }],
    ]);
  });

  it('never sends the built-in phrases to the server', async () => {
    const { fake } = renderAdmin();
    await draftReady();
    const before = fake.calls.length;
    fireEvent.click(group(/Diaper · Wet \d/));
    fireEvent.change(screen.getByRole('searchbox', { name: 'Search phrases' }), {
      target: { value: 'xixi' },
    });
    fireEvent.click(screen.getByRole('radio', { name: 'English' }));
    expect(fake.calls.length).toBe(before);
  });
});
