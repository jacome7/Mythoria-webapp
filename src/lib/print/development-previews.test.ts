import { developmentPreviews, matchingPreviews } from './development-previews';

const identity = {
  ticketId: 'ticket',
  printRequestId: 'order',
  proofVersion: 3,
  proofIdentity: 'current',
};
const proof = {
  proofIdentity: 'current',
  interiorUrl: 'https://storage.googleapis.com/b/i',
  coverUrl: 'https://storage.googleapis.com/b/c',
};
const response = { ...identity, proof };

it('accepts only matching proof previews and keeps a partial result', () => {
  expect(matchingPreviews(identity, response)).toEqual([proof.interiorUrl, proof.coverUrl]);
  expect(matchingPreviews(identity, { ...response, proof: { ...proof, coverUrl: null } })).toEqual([
    proof.interiorUrl,
    null,
  ]);
});
it.each([
  { ticketId: 'another' },
  { printRequestId: 'another' },
  { proofVersion: 2 },
  { proofIdentity: 'old' },
])('rejects mismatched proof %j', (change) => {
  expect(() => matchingPreviews({ ...identity, ...change }, response)).toThrow();
});
it('rejects non-Storage links', () => {
  expect(() =>
    matchingPreviews(identity, {
      ...response,
      proof: { ...proof, coverUrl: 'https://example.test' },
    }),
  ).toThrow();
});
it('never makes a remote request outside development', async () => {
  await expect(developmentPreviews(identity)).rejects.toThrow('disabled');
});
