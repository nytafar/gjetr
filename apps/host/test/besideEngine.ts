// The engine and the host's features side by side on one device's link, as link3.ts puts them (design 11): the
// engine is told of `park` alone, the features are opened by the link with all they offer, feature messages go
// to their session and the rest to the engine. Both speak v1's vocabulary; their answers land in one inbox.
import { clientMessage, hostMessage, linkPair, type ClientBody, type HostMessage } from '@gjetr/protocol';
import { FEATURE_MESSAGES, type FeatureMessage, type Features, type FeatureSession, type LiveEngine } from '@gjetr/engine';

const settle = async () => {
	for (let i = 0; i < 10; i++) await new Promise((r) => setTimeout(r, 0));
};

export async function besideEngine(engine: LiveEngine, features: Features, id: string, caps: { park?: boolean } = {}) {
	const device = { id, kind: 'phone' as const, name: id };
	const { server, client } = linkPair();
	engine.attach(server, device);
	const inbox: HostMessage[] = [];
	client.onMessage((m) => inbox.push(m));
	client.send(clientMessage({ t: 'hello', protocols: [1], app: { name: 't', version: '0' }, ...(caps.park ? { features: ['park'] } : {}) }));
	const session: FeatureSession = features.open({
		device,
		features: new Set(features.offered()),
		send: (b) => inbox.push(hostMessage(b)),
		sendBinary: () => {},
	});
	await settle();
	const send = async (b: ClientBody) => {
		if (FEATURE_MESSAGES.has(b.t)) session.message({ v: 1, ...b } as FeatureMessage);
		else client.send(clientMessage(b));
		await settle();
	};
	const of = <T extends HostMessage['t']>(t: T) => inbox.filter((m): m is Extract<HostMessage, { t: T }> => m.t === t);
	return { inbox, send, of, close: () => (session.close(), client.close()) };
}
