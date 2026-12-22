import { prepareZXingModule, readBarcodes } from 'zxing-wasm/reader';
import wasmUrl from 'zxing-wasm/reader/zxing_reader.wasm?url&inline';

// Keep the decoder on the same origin as Peero, including through the tunnel.
prepareZXingModule({ overrides: { locateFile: () => wasmUrl } });

export { readBarcodes };
