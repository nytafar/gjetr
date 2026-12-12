// Writes schema/v1.json from the zod schemas. Run: npm run schema (from the repo root).
import { writeFileSync } from 'node:fs';
import { z } from 'zod';
import { ClientMessage, HostMessage, PROTOCOL } from '../src/messages.ts';

const schema = {
	$schema: 'https://json-schema.org/draft/2020-12/schema',
	title: `gjetr-live wire protocol v${PROTOCOL}`,
	$defs: {
		ClientMessage: z.toJSONSchema(ClientMessage, { target: 'draft-2020-12' }),
		HostMessage: z.toJSONSchema(HostMessage, { target: 'draft-2020-12' }),
	},
};
writeFileSync(new URL('../schema/v1.json', import.meta.url), JSON.stringify(schema, null, 2) + '\n');
console.log('wrote schema/v1.json');
