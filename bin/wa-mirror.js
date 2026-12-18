#!/usr/bin/env node
'use strict';

require('../src/cli')
  .run(process.argv.slice(2))
  .then((code) => {
    if (code) process.exitCode = code;
  })
  .catch((err) => {
    console.error(`Erro fatal: ${err.message}`);
    process.exitCode = 1;
  });
