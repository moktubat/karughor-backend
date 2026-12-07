import { MongoMemoryReplSet } from 'mongodb-memory-server';
import type { TestProject } from 'vitest/node';

let replSet: MongoMemoryReplSet | undefined;

export default async function setup(project: TestProject) {
    // Single-node replica set on localhost: required for mongoose transactions
    // used by createOrder. The binary is downloaded once and cached locally.
    replSet = await MongoMemoryReplSet.create({
        replSet: { count: 1, storageEngine: 'wiredTiger' },
        instanceOpts: [{ ip: '127.0.0.1' }],
    });
    project.provide('mongoUri', replSet.getUri());

    return async () => {
        await replSet?.stop();
    };
}

declare module 'vitest' {
    export interface ProvidedContext {
        mongoUri: string;
    }
}
