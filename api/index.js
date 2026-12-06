import { createHandler } from '../server/app.js';

const { handleRequest } = createHandler();

export default async function handler(req, res) {
  return handleRequest(req, res);
}
