import * as runner from 'bun:test';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { blobStoreContract } from '../../otso-testkit/src/index';
import { memoryBlobStore } from '../src/index';
import { fileBlobStore, nodePlatform } from '../src/node';

blobStoreContract(runner, 'memory', () => memoryBlobStore());
blobStoreContract(runner, 'files', async () => fileBlobStore(await mkdtemp(join(tmpdir(), 'otso-blob-'))));

runner.test('the Node platform keeps each named store in its own folder and refuses keys that leave it', async () => {
	const platform = nodePlatform({ dataDir: await mkdtemp(join(tmpdir(), 'otso-node-')) });
	await platform.blob('state').put('a', '1');
	runner.expect(await platform.blob('media').get('a')).toBeNull();
	runner.expect(await (await platform.blob('state').get('a'))!.text()).toBe('1');
	await runner.expect(platform.blob('state').put('../escape', 'x')).rejects.toThrow('Invalid blob key');
	runner.expect(() => platform.blob('../state')).toThrow('Invalid blob store name');
});
