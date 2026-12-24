import { describe, it, expect } from 'vitest';
import {
  LARGE_SNIPPET_CHARACTERS,
  PLACEHOLDER_ENDPOINT,
  SNIPPET_LANGUAGES,
  buildRequestSnippet,
  snippetCopyNotice,
  snippetModelName,
  snippetThread,
  snippetUnavailableReason,
  snippetWithDisclaimer,
  type SnippetLanguage,
  type SnippetRequest,
} from './request-snippets';

const hostile = 'He said "hi" \\ $(rm -rf ~) `x`\nline two\ttab \u2028 end\nJSON';

function request(overrides: Partial<SnippetRequest> = {}): SnippetRequest {
  return {
    endpoint: 'http://127.0.0.1:5272/v1/',
    model: 'qwen3-0.6b',
    messages: [
      { role: 'system', content: 'Be brief.' },
      { role: 'user', content: hostile },
    ],
    temperature: 0.7,
    topP: 1,
    maxTokens: 256,
    ...overrides,
  };
}

describe('snippetThread', () => {
  it('folds the system prompt into the first user turn and skips empty and other roles', () => {
    const { messages, omittedAttachments, systemFolded } = snippetThread(' Be brief. ', [
      { role: 'user', content: 'hello' },
      { role: 'assistant', content: '   ' },
      { role: 'tool', content: 'ignored' },
      { role: 'assistant', content: 'hi there' },
    ]);
    expect(messages).toEqual([
      { role: 'user', content: 'Follow these instructions:\nBe brief.\n\nhello' },
      { role: 'assistant', content: 'hi there' },
    ]);
    expect(systemFolded).toBe(true);
    expect(omittedAttachments).toBe(false);
  });

  it('sends the thread as it is when there is no system prompt', () => {
    const { messages, systemFolded } = snippetThread('  ', [
      { role: 'user', content: 'hello' },
      { role: 'assistant', content: 'hi there' },
    ]);
    expect(messages).toEqual([
      { role: 'user', content: 'hello' },
      { role: 'assistant', content: 'hi there' },
    ]);
    expect(systemFolded).toBe(false);
  });

  it('keeps text parts, drops image and file parts, and says so', () => {
    const { messages, omittedAttachments } = snippetThread('', [
      {
        role: 'user',
        content: [
          { type: 'text', text: 'look' },
          { type: 'image_url', image_url: { url: 'data:image/png;base64,AAAA' } },
          { type: 'file_text', name: 'a.txt', text: 'body' },
        ],
      },
    ]);
    expect(messages).toEqual([{ role: 'user', content: 'look' }]);
    expect(omittedAttachments).toBe(true);
  });

  it('leaves out error notes and condensed turns, and keeps summaries and pinned turns', () => {
    const { messages, characters } = snippetThread('Be brief.', [
      { role: 'user', content: 'old question', condensed: true },
      { role: 'assistant', content: 'old answer', condensed: true },
      { role: 'assistant', content: 'summary of the old turns', condensed: true, isSummary: true },
      { role: 'user', content: 'pinned fact', condensed: true, pinned: true },
      { role: 'assistant', content: '[Error: model not loaded]', isError: true },
      { role: 'user', content: 'new question' },
    ]);
    // The summary opens the history, so the folded system prompt gives it a user turn to follow.
    expect(messages.map((m) => m.role)).toEqual(['user', 'assistant', 'user']);
    expect(messages[1].content).toBe('summary of the old turns');
    expect(messages[2].content).toBe('pinned fact\n\nnew question');
    expect(characters).toBe(messages.reduce((total, m) => total + m.content.length, 0));
  });

  it('merges the turns an errored reply leaves side by side, so roles still alternate', () => {
    const { messages } = snippetThread('', [
      { role: 'user', content: 'first' },
      { role: 'assistant', content: '[Error: model not loaded]', isError: true },
      { role: 'user', content: 'second' },
      { role: 'assistant', content: 'answer' },
    ]);
    expect(messages).toEqual([
      { role: 'user', content: 'first\n\nsecond' },
      { role: 'assistant', content: 'answer' },
    ]);
  });

  it('removes chat-template words a reply carries, as the stored reply does', () => {
    const { messages } = snippetThread('', [
      { role: 'user', content: 'hi' },
      { role: 'assistant', content: 'Hello there<|im_end|>\n<|im_start|>user' },
    ]);
    expect(messages[1]).toEqual({ role: 'assistant', content: 'Hello there' });
  });

  it('has nothing to copy for a system prompt or a reply that answers no user turn', () => {
    expect(snippetThread('Be brief.', []).messages).toEqual([]);
    expect(snippetThread('Be brief.', [{ role: 'assistant', content: 'unprompted' }]).messages).toEqual([]);
  });

  it('drops a turn that has only attachments', () => {
    const { messages, omittedAttachments } = snippetThread('', [
      { role: 'user', content: [{ type: 'image_url', image_url: { url: 'data:image/png;base64,AAAA' } }] },
    ]);
    expect(messages).toEqual([]);
    expect(omittedAttachments).toBe(true);
  });
});

describe('snippet notices', () => {
  const attachmentOnly = snippetThread('', [
    { role: 'user', content: [{ type: 'image_url', image_url: { url: 'data:image/png;base64,AAAA' } }] },
  ]);
  const LOCAL = 'http://127.0.0.1:5272/v1';

  it('says why there is nothing to copy, separating an empty thread from an attachment-only one', () => {
    expect(snippetUnavailableReason(snippetThread('', []), false)).toMatch(/send a message first/);
    expect(snippetUnavailableReason(attachmentOnly, true)).toMatch(/only images or attached files/);
    expect(snippetUnavailableReason(snippetThread('', [{ role: 'user', content: 'hi' }]), true)).toBeNull();
  });

  it('reports what was left out, how large the request is, and a placeholder endpoint', () => {
    const plain = snippetThread('', [{ role: 'user', content: 'hi' }]);
    expect(snippetCopyNotice('PowerShell', plain, LOCAL)).toMatch(/not an exact Playground replay/i);
    expect(snippetCopyNotice('PowerShell', attachmentOnly, LOCAL)).toContain('images and attached files are not included');
    expect(snippetCopyNotice('PowerShell', plain, '')).toContain('the URL is a placeholder');
    const large = snippetThread('', [{ role: 'user', content: 'x'.repeat(LARGE_SNIPPET_CHARACTERS + 1) }]);
    expect(snippetCopyNotice('cURL (bash)', large, LOCAL)).toMatch(/It is large \(60,001 characters\).*does not trim/);
    const atLimit = snippetThread('', [{ role: 'user', content: 'x'.repeat(LARGE_SNIPPET_CHARACTERS) }]);
    expect(snippetCopyNotice('cURL (bash)', atLimit, LOCAL)).not.toMatch(/large/);
  });

  it.each(['curl', 'powershell', 'python', 'javascript', 'csharp'] as SnippetLanguage[])(
    '%s keeps the replay limitations with the copied code',
    (language) => {
      const code = snippetWithDisclaimer(language, buildRequestSnippet(language, request()));
      const comment = language === 'javascript' || language === 'csharp' ? '//' : '#';
      expect(code).toContain(`${comment} Not an exact Playground replay:`);
      expect(code).toMatch(/host instructions/i);
      expect(code).toMatch(/top-k.*presence penalty.*seed/i);
      expect(code).toMatch(/web tools.*fetched page text/i);
      expect(code).toMatch(/history selection.*context trimming/i);
    },
  );

  it('says where the system prompt went when it was folded into the first user turn', () => {
    const folded = snippetThread('Be brief.', [{ role: 'user', content: 'hi' }]);
    expect(snippetCopyNotice('cURL (bash)', folded, LOCAL)).toContain('the system prompt is in the first user turn');
  });

  it('names a loaded model by its own build id, because the router answers an alias only through autoload', () => {
    const resident = [
      { alias: 'other', variantId: 'other-generic-cpu:1' },
      { alias: 'qwen3-0.6b', variantId: ' qwen3-0.6b-generic-cpu:4 ' },
    ];
    expect(snippetModelName('qwen3-0.6b', resident)).toBe('qwen3-0.6b-generic-cpu:4');
    // Not resident, or no usable id: the alias is all there is to send.
    expect(snippetModelName('phi-4', resident)).toBe('phi-4');
    expect(snippetModelName('qwen3-0.6b', [{ alias: 'qwen3-0.6b', variantId: '  ' }, { alias: 'qwen3-0.6b' }])).toBe('qwen3-0.6b');
    expect(snippetModelName('qwen3-0.6b', [])).toBe('qwen3-0.6b');
  });

  it('says so when the copied name is a loaded build rather than the alias the user picked', () => {
    const plain = snippetThread('', [{ role: 'user', content: 'hi' }]);
    expect(snippetCopyNotice('cURL (bash)', plain, LOCAL, { alias: 'qwen3-0.6b', name: 'qwen3-0.6b-generic-cpu:4' }))
      .toContain('naming the loaded build qwen3-0.6b-generic-cpu:4');
    expect(snippetCopyNotice('cURL (bash)', plain, LOCAL, { alias: 'qwen3-0.6b', name: 'qwen3-0.6b' }))
      .not.toMatch(/loaded build/);
  });

  it('warns that a model name only loads for requests from this computer when the endpoint is elsewhere', () => {
    const plain = snippetThread('', [{ role: 'user', content: 'hi' }]);
    const startsOnlyHere = /starts a model for a name only on requests from this computer/;
    for (const local of ['http://localhost:5272/v1', 'http://127.0.0.1:5272/v1', 'http://[::1]:5272/v1']) {
      expect(snippetCopyNotice('cURL (bash)', plain, local), local).not.toMatch(startsOnlyHere);
    }
    for (const remote of ['http://192.168.1.20:5272/v1', 'http://my-pc.local:5272/v1']) {
      // An alias was copied: the model is not loaded, so the user must load it and copy again.
      expect(snippetCopyNotice('cURL (bash)', plain, remote), remote).toMatch(/load the model in Flint and copy again/);
      expect(snippetCopyNotice('cURL (bash)', plain, remote, { alias: 'a', name: 'a' }), remote).toMatch(/load the model in Flint and copy again/);
      // A loaded build's id was copied: it works for any caller while the model stays loaded.
      expect(snippetCopyNotice('cURL (bash)', plain, remote, { alias: 'a', name: 'a-generic-cpu:1' }), remote)
        .toMatch(/keep the model loaded for a caller elsewhere/);
    }
  });
});

describe('buildRequestSnippet', () => {
  it('offers the documented languages and labels the bash-only one', () => {
    expect(SNIPPET_LANGUAGES.map((l) => l.id)).toEqual(['curl', 'powershell', 'python', 'javascript', 'csharp']);
    expect(SNIPPET_LANGUAGES.find((l) => l.id === 'curl')?.label).toBe('cURL (bash)');
  });

  it('single-quotes the cURL URL and survives a quote inside the endpoint', () => {
    expect(buildRequestSnippet('curl', request())).toContain("curl 'http://127.0.0.1:5272/v1/chat/completions' \\");
    const quoted = buildRequestSnippet('curl', request({ endpoint: "http://h/v1'; touch /tmp/x; '" }));
    expect(quoted.split('\n')[0]).toBe("curl 'http://h/v1'\\''; touch /tmp/x; '\\''/chat/completions' \\");
  });

  it.each(['curl', 'powershell', 'python', 'javascript', 'csharp'] as SnippetLanguage[])(
    '%s writes DEL, C1 controls and bidirectional controls as escapes, never raw',
    (language) => {
      const raw = 'a\u007fb\u0085c\u202ed\u2066e\u200ff\u061cg\u200bh\u200ci\u200dj\u2060k\ufeffl\u00adm';
      const snippet = buildRequestSnippet(language, request({ messages: [{ role: 'user', content: raw }] }));
      for (const char of raw) {
        if (char >= 'a' && char <= 'm') continue;
        expect(snippet).not.toContain(char);
      }
      expect(snippet).toMatch(/\\u007f/);
      expect(snippet).toMatch(/\\u202e/);
      expect(snippet).toMatch(/\\u200b/);
      expect(snippet).toMatch(/\\ufeff/);
    },
  );

  it('PowerShell sends an ASCII-only, round-tripping JSON body as UTF-8 bytes from a here-string', () => {
    const content = "naïve 日本語 😀 'quoted' \"dq\" $env:USERNAME `tick`\n'@\nrm";
    const snippet = buildRequestSnippet('powershell', request({ messages: [{ role: 'user', content }] }));
    const lines = snippet.split('\n');
    expect(lines[0]).toBe("$body = @'");
    const end = lines.indexOf("'@");
    expect(lines.filter((line) => line.startsWith("'@"))).toHaveLength(1);
    const body = lines.slice(1, end).join('\n');
    expect(/^[\x00-\x7f]*$/.test(body)).toBe(true);
    expect(JSON.parse(body).messages).toEqual([{ role: 'user', content }]);
    expect(snippet).toContain("-Uri 'http://127.0.0.1:5272/v1/chat/completions'");
    expect(snippet).toContain("-ContentType 'application/json; charset=utf-8'");
    expect(snippet).toContain('[System.Text.Encoding]::UTF8.GetBytes($body)');
  });

  it('C# leaves out a setting it cannot write as valid source', () => {
    const snippet = buildRequestSnippet('csharp', request({ temperature: NaN, topP: Infinity, maxTokens: 1e21 }));
    expect(snippet).not.toMatch(/Temperature =|TopP =|MaxOutputTokenCount =/);
    const ok = buildRequestSnippet('csharp', request({ temperature: 0.5, topP: 0.9, maxTokens: 12.9 }));
    expect(ok).toContain('Temperature = 0.5f,');
    expect(ok).toContain('TopP = 0.9f,');
    expect(ok).toContain('MaxOutputTokenCount = 12,');
    // The largest value a C# int holds is written; one more is left out.
    expect(buildRequestSnippet('csharp', request({ maxTokens: 2_147_483_647 })))
      .toContain('MaxOutputTokenCount = 2147483647,');
    expect(buildRequestSnippet('csharp', request({ maxTokens: 2_147_483_648 })))
      .not.toContain('MaxOutputTokenCount');
  });

  it('C# escapes a lone surrogate but keeps a valid pair intact', () => {
    const snippet = buildRequestSnippet('csharp', request({ messages: [{ role: 'user', content: 'a\ud83dz \ud83d\ude00 \ude00' }] }));
    expect(snippet).toContain('new UserChatMessage("a\\ud83dz \ud83d\ude00 \\ude00")');
    expect(snippet).not.toContain('\ufffd');
  });

  it('PowerShell doubles typographic single quotes in the endpoint as well', () => {
    const snippet = buildRequestSnippet('powershell', request({ endpoint: 'http://h/v1\u2019x\u2018' }));
    expect(snippet).toContain("-Uri 'http://h/v1\u2019\u2019x\u2018\u2018/chat/completions'");
  });

  it('PowerShell doubles a single quote inside the endpoint', () => {
    const snippet = buildRequestSnippet('powershell', request({ endpoint: "http://h/v1'x" }));
    expect(snippet).toContain("-Uri 'http://h/v1''x/chat/completions'");
  });

  it('cURL carries the JSON verbatim through a quoted heredoc, so no shell expansion happens', () => {
    const snippet = buildRequestSnippet('curl', request());
    expect(snippet).toContain("<<'JSON'");
    expect(snippet).toContain('http://127.0.0.1:5272/v1/chat/completions');
    const body = snippet.split("<<'JSON'\n")[1].replace(/\nJSON$/, '');
    expect(JSON.parse(body)).toEqual({
      model: 'qwen3-0.6b',
      messages: request().messages,
      temperature: 0.7,
      top_p: 1,
      max_tokens: 256,
    });
  });

  it('a user message that is the heredoc terminator cannot end the body early', () => {
    const snippet = buildRequestSnippet('curl', request({ messages: [{ role: 'user', content: 'JSON' }] }));
    const lines = snippet.split('\n');
    // JSON.stringify indents string values, so a bare "JSON" line only occurs as the terminator.
    expect(lines.filter((line) => line === 'JSON')).toHaveLength(1);
    expect(lines[lines.length - 1]).toBe('JSON');
  });

  it('omits settings that were not set', () => {
    const snippet = buildRequestSnippet(
      'curl',
      request({ temperature: undefined, topP: undefined, maxTokens: undefined })
    );
    expect(snippet).not.toMatch(/temperature|top_p|max_tokens/);
  });

  it('falls back to a placeholder endpoint while the service is stopped', () => {
    expect(buildRequestSnippet('python', request({ endpoint: '' }))).toContain(PLACEHOLDER_ENDPOINT);
    expect(buildRequestSnippet('curl', request({ endpoint: '  ' }))).toContain(`${PLACEHOLDER_ENDPOINT}/chat/completions`);
  });

  it('Python embeds the messages as a JSON literal that round-trips', () => {
    const snippet = buildRequestSnippet('python', request());
    expect(snippet).toContain('base_url="http://127.0.0.1:5272/v1"');
    expect(snippet).toContain('temperature=0.7,');
    expect(snippet).toContain('max_tokens=256,');
    const literal = snippet.split('messages=')[1].split(/\n {4}(?:temperature|top_p|max_tokens)=/)[0].replace(/,$/, '');
    expect(JSON.parse(literal)).toEqual(request().messages);
  });

  it('JavaScript passes the same JSON object the cURL body carries', () => {
    const snippet = buildRequestSnippet('javascript', request());
    expect(snippet).toContain('baseURL: "http://127.0.0.1:5272/v1"');
    const body = snippet
      .split('client.chat.completions.create(\n')[1]
      .split('\n);')[0]
      .split('\n')
      .map((line) => line.replace(/^ {2}/, ''))
      .join('\n');
    expect(JSON.parse(body).messages).toEqual(request().messages);
  });

  it('C# escapes quotes, backslashes, control characters and line separators', () => {
    const snippet = buildRequestSnippet('csharp', request());
    expect(snippet).toContain('new UserChatMessage("He said \\"hi\\" \\\\ $(rm -rf ~) `x`\\nline two\\ttab \\u2028 end\\nJSON")');
    expect(snippet).toContain('new SystemChatMessage("Be brief.")');
    expect(snippet).toContain('Temperature = 0.7f,');
    expect(snippet).toContain('MaxOutputTokenCount = 256,');
    // No raw newline may appear inside a string literal.
    for (const line of snippet.split('\n')) {
      expect((line.match(/(?<!\\)"/g) || []).length % 2).toBe(0);
    }
  });

  it('C# maps the assistant role', () => {
    const snippet = buildRequestSnippet('csharp', request({ messages: [{ role: 'assistant', content: 'ok' }] }));
    expect(snippet).toContain('new AssistantChatMessage("ok")');
  });
});
