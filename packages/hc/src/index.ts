export {
	hcClient,
	HcError,
	HC_GENERATION,
	type HcAttachOptions,
	type HcClient,
	type HcClientOptions,
	type HcCloseInfo,
	type HcEvent,
	type HcHello,
	type HcProcess,
	type HcSpawn,
	type HcState,
	type HcStream,
	type HcStreamHandlers,
	type HcSubscribeHandlers,
} from './client.ts';
export { encodeHcFrame, HcFrameDecoder, HcFrameKind, type HcFrame } from './frames.ts';
