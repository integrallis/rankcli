import { describe, it, expect, vi, beforeEach } from 'vitest';

// Mock dependencies
vi.mock('ora', () => ({
  default: () => ({
    start: vi.fn().mockReturnThis(),
    succeed: vi.fn().mockReturnThis(),
    fail: vi.fn().mockReturnThis(),
    warn: vi.fn().mockReturnThis(),
    text: '',
  }),
}));

vi.mock('../lib/config.js', () => ({
  isLoggedIn: vi.fn(() => true),
  getUserInfo: vi.fn(() => ({ planName: 'solo', userId: 'test-user' })),
  getAuthenticatedClient: vi.fn(() => Promise.resolve(null)),
  ensureApiKeyPlan: vi.fn(() => Promise.resolve(null)),
  WEB_APP_URL: 'https://rankcli.dev',
}));

vi.mock('../lib/upsell.js', async (importOriginal) => ({
  tierFromPlanId: (await importOriginal<typeof import('../lib/upsell.js')>()).tierFromPlanId,
  showUpsell: vi.fn(),
  hasFeature: vi.fn((tier: string, feature: string) => {
    if (tier === 'solo' && feature === 'auto_fix') return true;
    if (tier === 'free' && feature === 'auto_fix') return false;
    return false;
  }),
}));

// `fix` runs the same audit as `rankcli audit` (lib/site-audit.ts); the pipeline is mocked here
// and its own behaviour is covered by audit.test.ts.
const siteAudit = {
  primaryReport: { url: 'https://example.com', issues: [], healthScore: { overall: 65 }, pages: [] },
  issues: [
    { code: 'TITLE_MISSING', severity: 'error', category: 'on-page', title: 'Missing title tag', description: '', impact: '', howToFix: '', affectedUrls: ['https://example.com'] },
    { code: 'META_DESC_MISSING', severity: 'warning', category: 'on-page', title: 'Missing meta description', description: '', impact: '', howToFix: '', affectedUrls: ['https://example.com'] },
  ],
  score: 65,
  pagesAudited: 1,
  pagesDiscovered: 1,
  framework: 'Vite',
  checksRun: 280,
  auditMs: 10,
};
vi.mock('../lib/site-audit.js', () => ({
  runSiteAudit: vi.fn(() => Promise.resolve(siteAudit)),
}));

vi.mock('@rankcli/agent-runtime', () => ({
  generateFixes: vi.fn(() => Promise.resolve([
    {
      issue: { code: 'TITLE_MISSING', severity: 'error', category: 'seo', message: 'Missing title tag' },
      file: 'index.html',
      before: '',
      after: '<title>My Site</title>',
      explanation: 'Add a title tag',
      skipped: false,
    },
  ])),
  applyFixes: vi.fn(() => Promise.resolve({
    applied: [
      {
        issue: { code: 'TITLE_MISSING', severity: 'error', category: 'seo', message: 'Missing title tag' },
        file: 'index.html',
        applied: true,
      },
    ],
    skipped: [],
  })),
  detectFramework: vi.fn(() => Promise.resolve({
    success: true,
    data: { name: 'Vite', metaPattern: 'html-head' },
  })),
  // The real table lives in the runtime (FIX_FAMILIES); two families are enough here.
  fixCodeAliases: vi.fn((code: string) => {
    const families = [
      ['MISSING_TITLE', 'TITLE_MISSING'],
      ['MISSING_META_DESC', 'META_DESC_MISSING'],
      ['MISSING_SITEMAP', 'SITEMAP_MISSING'],
    ];
    return families.find(f => f.includes(code.toUpperCase())) ?? [code.toUpperCase()];
  }),
}));

// Import after mocks
import { fix, type FixOptions, type FixResult } from './fix.js';

describe('rankcli fix command', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  describe('input validation', () => {
    it('should require a URL', async () => {
      const result = await fix({} as FixOptions);
      expect(result.success).toBe(false);
      expect(result.error).toContain('URL');
    });

    it('should validate URL format', async () => {
      const result = await fix({ url: 'not-a-url' });
      expect(result.success).toBe(false);
      expect(result.error).toContain('Invalid URL');
    });

    it('should accept valid URL', async () => {
      const result = await fix({ 
        url: 'https://example.com',
        dryRun: true,
      });
      // Should succeed with valid URL
      expect(result.success).toBe(true);
    });
  });

  describe('dry-run mode', () => {
    it('should not apply changes in dry-run mode', async () => {
      const result = await fix({
        url: 'https://example.com',
        dryRun: true,
      });

      expect(result.success).toBe(true);
      expect(result.dryRun).toBe(true);
      expect(result.appliedCount).toBe(0);
    });

    it('should return fixes in dry-run mode', async () => {
      const result = await fix({
        url: 'https://example.com',
        dryRun: true,
      });

      expect(result.success).toBe(true);
      expect(result.fixes).toBeDefined();
      expect(result.fixes!.length).toBeGreaterThan(0);
    });
  });

  describe('auto mode', () => {
    it('should require auto flag to apply fixes', async () => {
      const result = await fix({
        url: 'https://example.com',
        // no auto flag
      });

      expect(result.success).toBe(true);
      expect(result.appliedCount).toBe(0); // Not applied without --auto
    });

    it('should apply fixes with auto flag', async () => {
      const result = await fix({
        url: 'https://example.com',
        auto: true,
      });

      expect(result.success).toBe(true);
      expect(result.appliedCount).toBe(1);
    });
  });

  describe('output formats', () => {
    it('should return JSON output when requested', async () => {
      const result = await fix({
        url: 'https://example.com',
        dryRun: true,
        output: 'json',
      });

      expect(result.success).toBe(true);
      expect(result.json).toBeDefined();

      const parsed = JSON.parse(result.json!);
      expect(parsed.url).toBe('https://example.com');
      expect(parsed.dryRun).toBe(true);
    });
  });

  describe('JSON output on every path', () => {
    // The generated GitHub workflow pipes `fix --auto --output json` into a
    // file and parses it - an empty stdout used to crash that step.
    // Local fixes are free on every plan (they run here, on the user's own key). A Free user
    // used to be refused with "Auto-fix requires Solo tier or higher".
    it('runs for a Free user instead of refusing', async () => {
      const config = await import('../lib/config.js');
      vi.mocked(config.getUserInfo).mockReturnValueOnce({ planName: 'Free' });
      const pipeline = await import('../lib/site-audit.js');
      vi.mocked(pipeline.runSiteAudit).mockResolvedValueOnce({ ...siteAudit, issues: [], score: 100 } as never);

      const result = await fix({ url: 'https://example.com', auto: true, output: 'json' });

      const parsed = JSON.parse(result.json!);
      expect(parsed.success).toBe(true);
      expect(parsed.error ?? '').not.toMatch(/Solo/);
    });

    it('prints JSON for an invalid URL', async () => {
      const result = await fix({ url: 'nope', auto: true, output: 'json' });
      expect(JSON.parse(result.json!).appliedCount).toBe(0);
    });

    it('prints JSON when there is nothing to fix', async () => {
      const pipeline = await import('../lib/site-audit.js');
      vi.mocked(pipeline.runSiteAudit).mockResolvedValueOnce({ ...siteAudit, issues: [], score: 100 } as never);

      const result = await fix({ url: 'https://example.com', auto: true, output: 'json' });

      const parsed = JSON.parse(result.json!);
      expect(parsed.success).toBe(true);
      expect(parsed.appliedCount).toBe(0);
    });
  });

  describe('the same audit as rankcli audit', () => {
    it('audits the URL alone with the shared pipeline', async () => {
      const pipeline = await import('../lib/site-audit.js');
      await fix({ url: 'https://example.com', dryRun: true });
      expect(pipeline.runSiteAudit).toHaveBeenCalledWith({ url: 'https://example.com', maxPages: 1 });
    });

    it('fails, instead of fixing an error page, when the URL could not be audited', async () => {
      const pipeline = await import('../lib/site-audit.js');
      vi.mocked(pipeline.runSiteAudit).mockResolvedValueOnce({
        ...siteAudit,
        score: 0,
        pageFailure: { code: 'HTTP_ERROR_STATUS', severity: 'error', category: 'indexability', title: 'Page returns HTTP 404', description: 'The audited URL answered with HTTP 404.', impact: '', howToFix: '', affectedUrls: [] },
      } as never);
      const result = await fix({ url: 'https://example.com/missing', auto: true, output: 'json' });
      expect(result.success).toBe(false);
      expect(JSON.parse(result.json!).error).toMatch(/HTTP 404/);
    });
  });

  describe('--only flag filtering', () => {
    it('should filter issues by code', async () => {
      const result = await fix({
        url: 'https://example.com',
        only: ['TITLE_MISSING'],
        dryRun: true,
      });

      expect(result.success).toBe(true);
      const runtime = await import('@rankcli/agent-runtime');
      const passed = vi.mocked(runtime.generateFixes).mock.calls[0][0];
      expect(passed.map(i => i.code)).toEqual(['TITLE_MISSING']);
    });

    it('accepts the fix codes a dry run prints, not only audit codes', async () => {
      const err = vi.spyOn(console, 'error').mockImplementation(() => {});
      try {
        await fix({ url: 'https://example.com', only: ['MISSING_META_DESC'], dryRun: true, output: 'json' });
        const runtime = await import('@rankcli/agent-runtime');
        const passed = vi.mocked(runtime.generateFixes).mock.calls[0][0];
        expect(passed.map(i => i.code)).toEqual(['META_DESC_MISSING']);
        expect(err).not.toHaveBeenCalled();
      } finally {
        err.mockRestore();
      }
    });

    it('says on stderr when an --only code matches nothing', async () => {
      const err = vi.spyOn(console, 'error').mockImplementation(() => {});
      try {
        await fix({ url: 'https://example.com', only: ['MISSING_TITLE', 'MISSING_SITEMAP'], dryRun: true, output: 'json' });
        expect(err).toHaveBeenCalledTimes(1);
        expect(String(err.mock.calls[0][0])).toContain('--only MISSING_SITEMAP matched no issue');
      } finally {
        err.mockRestore();
      }
    });
  });

  describe('dry run JSON', () => {
    it('includes the proposed change so it can be reviewed', async () => {
      const runtime = await import('@rankcli/agent-runtime');
      vi.mocked(runtime.generateFixes).mockResolvedValueOnce([
        {
          issue: { code: 'MISSING_PRECONNECT', severity: 'info', message: 'Missing preconnect hints' },
          file: 'index.html',
          before: '<meta charset="UTF-8" />',
          after: '<meta charset="UTF-8" />\n    <link rel="preconnect" href="https://cdn.test" />',
          explanation: 'Added preconnect hints for https://cdn.test',
        },
        {
          issue: { code: 'MISSING_SITEMAP', severity: 'warning', message: 'No sitemap.xml found' },
          file: 'public/sitemap.xml',
          before: null,
          after: '<urlset></urlset>',
          explanation: 'Created sitemap.xml',
        },
      ]);
      const result = await fix({ url: 'https://example.com', dryRun: true, output: 'json' });
      const out = JSON.parse(result.json!);
      expect(out.fixes[0]).toMatchObject({
        code: 'MISSING_PRECONNECT',
        before: '<meta charset="UTF-8" />',
        after: expect.stringContaining('preconnect'),
        explanation: expect.stringContaining('cdn.test'),
      });
      expect(out.fixes[1]).toMatchObject({ file: 'public/sitemap.xml', newFile: true, content: '<urlset></urlset>' });
    });
  });
});

describe('commit message generation', () => {
  it('should generate commit message with --commit flag when fixes applied', async () => {
    const result = await fix({
      url: 'https://example.com',
      auto: true,
      commit: true,
    });

    expect(result.success).toBe(true);
    // Commit message is generated based on applied fixes
    // If no fixes were marked as applied in the mock, message may be empty
    if (result.appliedCount && result.appliedCount > 0) {
      expect(result.commitMessage).toBeDefined();
    }
  });

  it('should have appliedCount when fixes are applied', async () => {
    const result = await fix({
      url: 'https://example.com',
      auto: true,
      commit: true,
    });

    expect(result.success).toBe(true);
    expect(result.appliedCount).toBe(1);
  });
});
