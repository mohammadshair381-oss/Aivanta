import { generateMasterKey } from '@triggerx/core';

// Prints a new master key. It is shown once and never stored by TriggerX: put it in the env files.
const id = process.argv[2];
console.log(generateMasterKey(id));
