import express from 'express';
import { authenticateToken } from '../middleware/auth.js';
import { asyncHandler, HttpError } from '../lib/http.js';
import { reviewText } from '../services/languageTool.js';

const router = express.Router();
router.use(authenticateToken);

router.post('/review', asyncHandler(async (req, res) => {
  if (req.body?.text != null && typeof req.body.text !== 'string') {
    throw new HttpError('O texto precisa ser uma sequência de caracteres.', 400, 'invalid_text');
  }
  res.json(await reviewText(req.body?.text));
}));

export default router;
