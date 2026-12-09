import { createVercelPaymentHandler } from '../../src/server/vercelHandler.js';

export const config = { api: { bodyParser: false } };
export default createVercelPaymentHandler();
