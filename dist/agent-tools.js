function getImportInstructions() {
	return {
		accountUrl: document.getElementById('foodora-account').href,
		steps: [
			'Sign in to foodora.cz and open the account page.',
			'Under Osobní údaje, choose Stáhnout JSON and wait for the download to finish.',
			'Select the latest mydata.json download (possibly numbered) in #file. Select related exports together.',
			'Wait until get_import_status or the data-state of #import-status reports success, partial or error. Check for skipped files and overlapping dates.'
		],
		processing: 'The page processes exports in browser memory. Reloading clears the data.'
	};
}

function getImportStatus() {
	// Filenames can contain personal data. Only the original import call returns them.
	const { errors, ...status } = importStatus;
	return { ...status, errors: (errors || []).map(error => error.message) };
}

async function registerAgentTools() {
	if (typeof document.modelContext?.registerTool !== 'function') return;
	const tools = [
		{
			name: 'import_foodora_json',
			description: 'Import user-provided Foodora/DameJidlo JSON text into this page. Valid files replace the current view together. Reports skipped files and duplicates. For local files use the file picker. No server upload or local path access.',
			inputSchema: {
				type: 'object', additionalProperties: false, required: ['files'],
				properties: {
					files: {
						type: 'array', minItems: 1,
						items: {
							type: 'object', additionalProperties: false, required: ['name', 'content'],
							properties: {
								name: { type: 'string' },
								content: { type: 'string', description: 'JSON export text containing profile, orders and optional addresses.' }
							}
						}
					}
				}
			},
			annotations: { readOnlyHint: false, untrustedContentHint: true },
			execute: async input => importJsonFiles(input?.files)
		},
		{
			name: 'get_import_instructions',
			description: 'Find the Foodora account URL and steps to download and import a JSON export.',
			execute: getImportInstructions
		},
		{
			name: 'get_import_status',
			description: 'Check the latest import attempt, file and order counts, date coverage, duplicates, missing meal details and validation errors.',
			execute: getImportStatus
		},
		{
			name: 'get_order_summary',
			description: 'Read aggregate spending in CZK and date range for the whole imported batch, independent of month filters. Returns only status while idle, loading or after an error. Demo results are marked demo.',
			execute: getOrderSummary
		}
	];
	for (const tool of tools) {
		try {
			await document.modelContext.registerTool({
				inputSchema: { type: 'object', properties: {}, additionalProperties: false },
				annotations: { readOnlyHint: true },
				...tool
			});
		} catch {
			// A browser may reject one tool while supporting the others.
			console.warn('WebMCP tool could not be registered:', tool.name);
		}
	}
}
