import mongoose from 'mongoose';

// Sequence counters (e.g. order numbers). One document per sequence name.
const counterSchema = new mongoose.Schema({ _id: String, seq: { type: Number, default: 0 } });

export default mongoose.models.Counter || mongoose.model('Counter', counterSchema);
