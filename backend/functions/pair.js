const { appFor } = require(Runtime.getFunctions()['runtime'].path);
const { resolvePairToken } = require(Runtime.getFunctions()['pair-auth'].path);
const { pairPage, pairError, rememberedRobot } = require(Runtime.getFunctions()['pair-page'].path);

// Opening a text or generating a link preview only reads the picker. The native form owns assignment.
exports.handler = async (context, event, callback) => {
  try {
    const { store } = appFor(context);
    const token = await resolvePairToken(context, store.claims, event.p);
    if (!token) return callback(null, pairError(410));
    const info = await store.pairingInfo(token, rememberedRobot(event));
    return callback(null, pairPage(info, event.p, token));
  } catch (error) { return callback(null, pairError(error?.status)); }
};
