import { createVercelPaymentHandler } from '../../src/server/vercelHandler';

export const config = { api: { bodyParser: false } };
export default createVercelPaymentHandler();
