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
import { CONFIG_ERROR, signRequest } from '../../credentials/MicronApi.credentials';
import { DEVICE_INFO_URL, ORDERS_URL } from '../../credentials/micronSigning';
import { fetchDay, makeDays, makeSender, orderToLines } from './orders';
import { devicesToAisles, parseDeviceCodes } from './aisles';

export class Micron implements INodeType {
	description: INodeTypeDescription = {
		displayName: 'Micron',
		name: 'micron',
		icon: { light: 'file:micron.svg', dark: 'file:micron.dark.svg' },
		group: ['input'],
		version: [1],
		subtitle: '={{ $parameter["operation"] === "aisles" ? "Get aisles" : "Get orders" }}',
		description: 'Get orders and the current state per aisle from the Micron (Weimi) API',
		defaults: { name: 'Micron' },
		inputs: [NodeConnectionTypes.Main],
		outputs: [NodeConnectionTypes.Main],
		usableAsTool: undefined,
		credentials: [{ name: 'micronApi', required: true, testedBy: 'micronApiTest' }],
		properties: [
			{
				displayName: 'Operation',
				name: 'operation',
				type: 'options',
				noDataExpression: true,
				options: [
					{
						name: 'Get Orders',
						value: 'orders',
						action: 'Get orders',
						description: 'Get paid orders for a period',
					},
					{
						name: 'Get Aisles',
						value: 'aisles',
						action: 'Get aisles',
						description: 'Get product, capacity and current stock per aisle (read only)',
					},
				],
				default: 'orders',
			},
			{
				displayName: 'Device Codes',
				name: 'deviceCodes',
				type: 'string',
				default: '',
				placeholder: '12345678, 87654321',
				description: 'Device codes separated by commas. Empty = all devices.',
				displayOptions: { show: { operation: ['aisles'] } },
			},
			{
				displayName: 'Start Date',
				name: 'startDate',
				type: 'dateTime',
				default: '',
				required: true,
				description: 'First day, in Europe/Amsterdam time',
				displayOptions: { show: { operation: ['orders'] } },
			},
			{
				displayName: 'End Date',
				name: 'endDate',
				type: 'dateTime',
				default: '',
				required: true,
				description: 'Last day, in Europe/Amsterdam time (this day is included). Maximum 62 days.',
				displayOptions: { show: { operation: ['orders'] } },
			},
			{
				displayName: 'Output',
				name: 'output',
				type: 'options',
				options: [
					{ name: 'One Item per Order Line', value: 'lines' },
					{ name: 'One Item per Order (Raw)', value: 'orders' },
				],
				default: 'lines',
				displayOptions: { show: { operation: ['orders'] } },
			},
		],
	};

	methods = {
		credentialTest: {
			// Only a short result: never response text from Micron or values from the credential.
			async micronApiTest(
				this: ICredentialTestFunctions,
				credential: ICredentialsDecrypted<ICredentialDataDecryptedObject>,
			): Promise<INodeCredentialTestResult> {
				try {
					const o = await signRequest(credential.data ?? {}, {
						method: 'POST',
						url: ORDERS_URL,
						body: {
							current: 1,
							size: 1,
							payStatus: 4,
							tradeStartTimeS: '2020-01-01 00:00:00',
							tradeStartTimeE: '2020-01-01 00:01:00',
						},
					});
					// ICredentialTestFunctions only has the old request helper (no httpRequest).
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
					const hasCode = code !== undefined && !Number.isNaN(code);
					if (r.statusCode === 200 && (!hasCode || code === 200)) {
						return { status: 'OK', message: 'OK' };
					}
					return {
						status: 'Error',
						message: `Failed (HTTP ${r.statusCode}${hasCode ? ` / code ${code}` : ''})`,
					};
				} catch (e) {
					const m = e instanceof Error ? e.message : '';
					return {
						status: 'Error',
						message: m.startsWith(CONFIG_ERROR) ? m : 'Failed (unreachable)',
					};
				}
			},
		},
	};

	async execute(this: IExecuteFunctions): Promise<INodeExecutionData[][]> {
		const items = this.getInputData();
		const out: INodeExecutionData[] = [];

		for (let i = 0; i < items.length; i++) {
			try {
				const operation = this.getNodeParameter('operation', i, 'orders') as string;
				if (operation === 'aisles') {
					const deviceCodes = parseDeviceCodes(
						this.getNode(),
						this.getNodeParameter('deviceCodes', i, ''),
					);
					const sendGet = makeSender(this.getNode(), async () => {
						return await this.helpers.httpRequestWithAuthentication.call(this, 'micronApi', {
							method: 'GET',
							url: DEVICE_INFO_URL,
							qs: { deviceCodes },
							json: false,
						});
					});
					for (const aisle of devicesToAisles(this.getNode(), await sendGet({}))) {
						out.push({ json: aisle as unknown as IDataObject, pairedItem: { item: i } });
					}
					continue;
				}
				const startDate = this.getNodeParameter('startDate', i) as string;
				const endDate = this.getNodeParameter('endDate', i) as string;
				const output = this.getNodeParameter('output', i) as string;

				let days;
				try {
					days = makeDays(this.getNode(), startDate, endDate);
				} catch (e) {
					throw new NodeOperationError(this.getNode(), (e as Error).message, { itemIndex: i });
				}

				const send = makeSender(this.getNode(), async (body) => {
					return await this.helpers.httpRequestWithAuthentication.call(this, 'micronApi', {
						method: 'POST',
						url: ORDERS_URL,
						body: body as IDataObject,
						json: false,
					});
				});

				for (const day of days) {
					const orders = await fetchDay(this.getNode(), send, day);
					for (const order of orders) {
						if (output === 'orders') {
							out.push({ json: order as IDataObject, pairedItem: { item: i } });
						} else {
							for (const line of orderToLines(order)) {
								out.push({ json: line as unknown as IDataObject, pairedItem: { item: i } });
							}
						}
					}
				}
			} catch (error) {
				if (this.continueOnFail()) {
					out.push({ json: { error: (error as Error).message }, pairedItem: { item: i } });
					continue;
				}
				throw new NodeOperationError(this.getNode(), error as Error, { itemIndex: i });
			}
		}
		return [out];
	}
}
