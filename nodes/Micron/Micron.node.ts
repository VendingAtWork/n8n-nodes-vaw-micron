import type {
	IDataObject,
	IExecuteFunctions,
	INodeExecutionData,
	INodeType,
	INodeTypeDescription,
} from 'n8n-workflow';
import { NodeConnectionTypes, NodeOperationError } from 'n8n-workflow';
import { bonNaarRegels, haalDag, maakDagen, maakVerzender, PAD } from './ophalen';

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
		credentials: [{ name: 'micronApi', required: true }],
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
					const credentials = await this.getCredentials('micronApi', i);
					const basis = String(credentials.baseUrl).replace(/\/+$/, '');
					return await this.helpers.httpRequestWithAuthentication.call(this, 'micronApi', {
						method: 'POST',
						url: `${basis}${PAD}`,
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
