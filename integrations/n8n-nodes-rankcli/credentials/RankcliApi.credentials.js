'use strict';

class RankcliApi {
  constructor() {
    this.name = 'rankcliApi';
    this.displayName = 'RankCLI API';
    this.documentationUrl = 'https://rankcli.dev/docs';
    this.properties = [
      {
        displayName: 'API Key',
        name: 'apiKey',
        type: 'string',
        typeOptions: { password: true },
        default: '',
        required: true,
        description: 'RankCLI API key (rankcli_...) from https://rankcli.dev/account?tab=api-keys',
      },
      {
        displayName: 'Endpoint URL',
        name: 'endpointUrl',
        type: 'string',
        default: 'https://mcp.rankcli.dev/mcp',
        description: 'Hosted RankCLI MCP/JSON-RPC endpoint URL',
      },
    ];
    this.authenticate = {
      type: 'generic',
      properties: {
        headers: {
          Authorization: '=Bearer {{$credentials.apiKey}}',
        },
      },
    };
  }
}

module.exports = { RankcliApi };
