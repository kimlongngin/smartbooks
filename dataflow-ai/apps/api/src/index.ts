import { createApp } from './app';
import { config } from './config';
import { logger, prisma, businessPool, readerPool } from './lib/core';
import { stopAllLiveSessions } from './lib/meetings/liveMeetingEngine';
import { startMonthEndReminders, stopMonthEndReminders } from './lib/monthEndReminders';
import { startSocialScheduler, stopSocialScheduler } from './lib/socialPublisher';
import { startWebChatHoldSweeper, stopWebChatHoldSweeper } from './lib/webChat';
import { startSocialInbox, stopSocialInbox } from './lib/socialInbox';
import { startOrderKhqrWatcher } from './lib/orderKhqr';
import { startListsScheduler } from './lib/lists';
import { startReportScheduler, stopReportScheduler } from './lib/reports/scheduler';

const app = createApp();
const server = app.listen(config.port, '0.0.0.0', () =>
  logger.info({ port: config.port, host: '0.0.0.0' }, 'AutoBooks API listening (LAN + localhost)'),
);
startMonthEndReminders();
startSocialScheduler();
startWebChatHoldSweeper();
startSocialInbox();
// Pay-page KHQR payments are found even after a restart or when the customer closed the page.
startOrderKhqrWatcher();
// Memorized transactions when due; depreciation once a month has ended.
startListsScheduler();
// Scheduled reports: emailed (PDF/Excel) and posted to notifications when due.
startReportScheduler();

async function shutdown() {
  stopMonthEndReminders();
  stopReportScheduler();
  stopSocialScheduler();
  stopWebChatHoldSweeper();
  stopSocialInbox();
  server.close();
  // Save what live meetings have written so far and end their speech workers.
  await Promise.race([stopAllLiveSessions(), new Promise((r) => setTimeout(r, 10_000))]);
  await Promise.allSettled([prisma.$disconnect(), businessPool.end(), readerPool.end()]);
  process.exit(0);
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
