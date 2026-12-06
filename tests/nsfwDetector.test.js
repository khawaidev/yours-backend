'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { isNsfwPrompt, isClothingPrompt } = require('../dist/services/nsfwDetector');

test('clothed and lingerie requests stay on the safe path', () => {
  const safe = [
    'send me a pic in a bra',
    'show me your new panties',
    'a photo in lingerie',
    'send a selfie in a red dress',
    'you look so sexy in that outfit',
    'wearing a bikini at the beach',
    'put on a dress',
  ];
  for (const text of safe) {
    assert.equal(isNsfwPrompt(text), false, text);
  }
});

test('nude and explicit requests use the NSFW path', () => {
  const nsfw = [
    'send me a nude',
    'show me your naked body',
    'topless pic please',
    'take off your dress',
    'show your pussy',
    'a fully explicit sex photo',
    'strip for me',
    'bare breasts',
    'cum on my face',
  ];
  for (const text of nsfw) {
    assert.equal(isNsfwPrompt(text), true, text);
  }
});

test('clothing prompts are detected for previous-media continuity', () => {
  assert.equal(isClothingPrompt('put on a dress'), true);
  assert.equal(isClothingPrompt('send one in a bra'), true);
  assert.equal(isClothingPrompt('another angle'), false);
});
