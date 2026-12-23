'use strict';

const path = require('node:path');
const { loadConfig } = require('../src/config');
const { main } = require('../src/index');

process.env.NODE_ENV = process.env.NODE_ENV || 'development';
const config = loadConfig({ cwd: path.resolve(__dirname, '..') });
config.logLevel = 'debug';
main({ config });
