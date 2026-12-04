import type {
	ICredentialDataDecryptedObject,
	ICredentialTestFunctions,
	ICredentialsDecrypted,
	IDataObject,
	IExecuteFunctions,
	INodeCredentialTestResult,
	INodeExecutionData,
	INodeType,
	INodeTypeDescription,
} from 'n8n-workflow';
import { NodeConnectionTypes, NodeOperationError } from 'n8n-workflow';
import { CONFIG_FOUT, ondertekenAanvraag } from '../../credentials/MicronApi.credentials';
import { MICRON_URL } from '../../credentials/micronSigning';
import { bonNaarRegels, haalDag, maakDagen, maakVerzender } from './ophalen';

export class Micron implements INodeType {
	description: INodeTypeDescription = {
		displayName: 'Micron',
		name: 'micron',
		icon: { light: 'file:micron.svg', dark: 'file:micron.dark.svg' },
		group: ['input'],
		version: [1],
		subtitle: 'Bonnen ophalen',
		description: 'Haal bonnen op uit de Micron-API (Weimi)',
		defaults: { name: 'Micron' },
		inputs: [NodeConnectionTypes.Main],
		outputs: [NodeConnectionTypes.Main],
		usableAsTool: undefined,
		credentials: [{ name: 'micronApi', required: true, testedBy: 'micronApiTest' }],
		properties: [
			{
				displayName: 'Bewerking',
				name: 'operation',
				type: 'options',
				noDataExpression: true,
				options: [
					{
						name: 'Bonnen Ophalen',
						value: 'bonnen',
						action: 'Bonnen ophalen',
						description: 'Betaalde bonnen van een periode ophalen',
					},
				],
				default: 'bonnen',
			},
			{
				displayName: 'Van',
				name: 'van',
				type: 'dateTime',
				default: '',
				required: true,
				description: 'Eerste dag, in Nederlandse tijd',
			},
			{
				displayName: 'Tot',
				name: 'tot',
				type: 'dateTime',
				default: '',
				required: true,
				description: 'Laatste dag, in Nederlandse tijd (deze dag telt mee). Maximaal 62 dagen.',
			},
			{
				displayName: 'Uitvoer',
				name: 'uitvoer',
				type: 'options',
				options: [
					{ name: 'Per Bonregel', value: 'regels' },
					{ name: 'Per Bon (Ruw)', value: 'bonnen' },
				],
				default: 'regels',
			},
		],
	};

	methods = {
		credentialTest: {
			// Alleen een korte uitkomst: nooit de antwoordtekst van Micron of waarden uit de credential.
			async micronApiTest(
				this: ICredentialTestFunctions,
				credential: ICredentialsDecrypted<ICredentialDataDecryptedObject>,
			): Promise<INodeCredentialTestResult> {
				try {
					const o = await ondertekenAanvraag(credential.data ?? {}, {
						method: 'POST',
						url: MICRON_URL,
						body: {
							current: 1,
							size: 1,
							payStatus: 4,
							tradeStartTimeS: '2020-01-01 00:00:00',
							tradeStartTimeE: '2020-01-01 00:01:00',
						},
					});
					// ICredentialTestFunctions heeft alleen de oude request-helper (geen httpRequest).
					// eslint-disable-next-line @n8n/community-nodes/no-deprecated-workflow-functions
					const r = (await this.helpers.request({
						method: 'POST',
						uri: o.url,
						headers: o.headers,
						body: o.body,
						followRedirect: false,
						simple: false,
						resolveWithFullResponse: true,
						timeout: 30000,
					})) as { statusCode: number; body: unknown };
					let code: number | undefined;
					try {
						const b = typeof r.body === 'string' ? JSON.parse(r.body) : r.body;
						code = Number((b as { code?: unknown }).code);
					} catch {
						code = undefined;
					}
					const heeftCode = code !== undefined && !Number.isNaN(code);
					if (r.statusCode === 200 && (!heeftCode || code === 200)) {
						return { status: 'OK', message: 'OK' };
					}
					return {
						status: 'Error',
						message: `Mislukt (HTTP ${r.statusCode}${heeftCode ? ` / code ${code}` : ''})`,
					};
				} catch (e) {
					const m = e instanceof Error ? e.message : '';
					return {
						status: 'Error',
						message: m.startsWith(CONFIG_FOUT) ? m : 'Mislukt (niet bereikbaar)',
					};
				}
			},
		},
	};

	async execute(this: IExecuteFunctions): Promise<INodeExecutionData[][]> {
		const items = this.getInputData();
		const uit: INodeExecutionData[] = [];

		for (let i = 0; i < items.length; i++) {
			try {
				const van = this.getNodeParameter('van', i) as string;
				const tot = this.getNodeParameter('tot', i) as string;
				const uitvoer = this.getNodeParameter('uitvoer', i) as string;

				let dagen;
				try {
					dagen = maakDagen(this.getNode(), van, tot);
				} catch (e) {
					throw new NodeOperationError(this.getNode(), (e as Error).message, { itemIndex: i });
				}

				const verzend = maakVerzender(this.getNode(), async (body) => {
					return await this.helpers.httpRequestWithAuthentication.call(this, 'micronApi', {
						method: 'POST',
						url: MICRON_URL,
						body: body as IDataObject,
						json: false,
					});
				});

				for (const dag of dagen) {
					const bonnen = await haalDag(this.getNode(), verzend, dag);
					for (const bon of bonnen) {
						if (uitvoer === 'bonnen') {
							uit.push({ json: bon as IDataObject, pairedItem: { item: i } });
						} else {
							for (const regel of bonNaarRegels(bon)) {
								uit.push({ json: regel as unknown as IDataObject, pairedItem: { item: i } });
							}
						}
					}
				}
			} catch (error) {
				if (this.continueOnFail()) {
					uit.push({ json: { error: (error as Error).message }, pairedItem: { item: i } });
					continue;
				}
				throw new NodeOperationError(this.getNode(), error as Error, { itemIndex: i });
			}
		}
		return [uit];
	}
}
