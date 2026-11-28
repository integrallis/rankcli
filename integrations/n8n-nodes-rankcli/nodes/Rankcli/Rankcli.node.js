'use strict';

class Rankcli {
  constructor() {
    this.description = {
      displayName: 'RankCLI',
      name: 'rankcli',
      icon: 'file:rankcli.svg',
      group: ['transform'],
      version: 1,
      subtitle: '={{$parameter["operation"]}}',
      description: 'Run 280+ technical SEO & AI-search audits, monitor sites, and generate white-label client reports via RankCLI',
      defaults: { name: 'RankCLI' },
      inputs: ['main'],
      outputs: ['main'],
      credentials: [
        {
          name: 'rankcliApi',
          required: true,
        },
      ],
      properties: [
        {
          displayName: 'Operation',
          name: 'operation',
          type: 'options',
          noDataExpression: true,
          options: [
            { name: 'SEO Audit (1 Page)', value: 'seo_audit', description: 'Run 280+ technical SEO & AI-readiness checks on a URL' },
            { name: 'Cloud Deep Audit (Multi-Page)', value: 'rankcli_cloud_audit', description: 'Crawl up to 25 (Solo), 50 (Pro), or 100 (Agency) pages' },
            { name: 'AI-Search / GEO Check', value: 'seo_geo_check', description: 'Check live AI crawler access (OAI-SearchBot, Claude-SearchBot, PerplexityBot)' },
            { name: 'Watch Site (Scheduled Monitoring)', value: 'rankcli_watch_site', description: 'Add a domain to RankCLI scheduled monitoring & alerts' },
            { name: 'Generate White-Label Client Report', value: 'rankcli_client_report', description: 'Audit a client URL and return a white-label share link (Agency / 14-day trial)' },
            { name: 'Compare Two URLs', value: 'seo_compare', description: 'Side-by-side technical SEO comparison between two URLs' },
          ],
          default: 'seo_audit',
        },
        {
          displayName: 'URL',
          name: 'url',
          type: 'string',
          default: '',
          required: true,
          placeholder: 'https://client-site.com',
          displayOptions: {
            hide: { operation: ['seo_compare'] },
          },
        },
        {
          displayName: 'First URL',
          name: 'url1',
          type: 'string',
          default: '',
          required: true,
          displayOptions: {
            show: { operation: ['seo_compare'] },
          },
        },
        {
          displayName: 'Second URL',
          name: 'url2',
          type: 'string',
          default: '',
          required: true,
          displayOptions: {
            show: { operation: ['seo_compare'] },
          },
        },
        {
          displayName: 'Max Pages',
          name: 'maxPages',
          type: 'number',
          default: 25,
          displayOptions: {
            show: { operation: ['rankcli_cloud_audit'] },
          },
        },
        {
          displayName: 'Client / Project Name',
          name: 'clientName',
          type: 'string',
          default: '',
          displayOptions: {
            show: { operation: ['rankcli_watch_site', 'rankcli_client_report'] },
          },
        },
        {
          displayName: 'Report Expiry (Days)',
          name: 'expiryDays',
          type: 'number',
          default: 30,
          description: '0 for no expiry',
          displayOptions: {
            show: { operation: ['rankcli_client_report'] },
          },
        },
      ],
    };
  }

  async execute() {
    const items = this.getInputData();
    const creds = await this.getCredentials('rankcliApi');
    const endpoint = creds.endpointUrl || 'https://mcp.rankcli.dev/mcp';
    const out = [];

    for (let i = 0; i < items.length; i++) {
      const operation = this.getNodeParameter('operation', i);
      const args = {};
      if (operation === 'seo_compare') {
        args.url1 = this.getNodeParameter('url1', i);
        args.url2 = this.getNodeParameter('url2', i);
      } else {
        args.url = this.getNodeParameter('url', i);
      }
      if (operation === 'rankcli_cloud_audit') {
        args.max_pages = this.getNodeParameter('maxPages', i);
      }
      if (operation === 'rankcli_watch_site') {
        const name = this.getNodeParameter('clientName', i);
        if (name) args.name = name;
      }
      if (operation === 'rankcli_client_report') {
        const clientName = this.getNodeParameter('clientName', i);
        if (clientName) args.client_name = clientName;
        args.expiry_days = this.getNodeParameter('expiryDays', i);
      }

      const res = await fetch(endpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${creds.apiKey}`,
        },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: i + 1,
          method: 'tools/call',
          params: { name: operation, arguments: args },
        }),
      });

      const payload = await res.json();
      if (!res.ok || payload.error || payload.result?.isError) {
        const message =
          payload.error?.message ||
          payload.result?.content?.[0]?.text ||
          `RankCLI request failed (${res.status})`;
        throw new Error(message);
      }

      const markdown = payload.result?.content?.[0]?.text || '';
      const shareUrlMatch = markdown.match(/https:\/\/rankcli\.dev\/report\/[a-f0-9]{32}/);
      const scoreMatch = markdown.match(/Score:\*\*\s*(\d+)\/100/i);

      out.push({
        json: {
          operation,
          ...args,
          score: scoreMatch ? Number(scoreMatch[1]) : null,
          shareUrl: shareUrlMatch ? shareUrlMatch[0] : null,
          markdown,
        },
        pairedItem: { item: i },
      });
    }

    return [out];
  }
}

module.exports = { Rankcli };
