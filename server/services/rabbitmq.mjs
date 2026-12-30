import amqp from "amqplib";
import { createDiagnostic } from "../observability.mjs";

const EXCHANGE = "orbit.events";
const DLX_EXCHANGE = "orbit.dlx";
const QUEUE_BINDINGS = [
  { queue: "q.snapshot.compact", routingKey: "planet.checkpoint" },
  { queue: "q.explore.index", routingKey: "planet.publish" },
  { queue: "q.export.render", routingKey: "export.request" },
  { queue: "q.ai.metering", routingKey: "nebula.usage" },
];

export async function createRabbitMqService({ url, obs } = {}) {
  const amqpUrl = (url || process.env.RABBITMQ_URL || "").trim();
  let conn = null;
  let ch = null;
  let mode = "fallback";
  let publishedCount = 0;
  let consumedCount = 0;

  const fallbackHandlers = new Map();

  if (amqpUrl) {
    try {
      conn = await amqp.connect(amqpUrl, { timeout: 4000 });
      conn.on("error", (err) => {
        obs?.recordDiagnostic(
          createDiagnostic({
            code: "ORBIT_RABBITMQ_CONN_ERR",
            severity: "warn",
            subsystem: "rabbitmq",
            sourceFile: "server/services/rabbitmq.mjs",
            summary: "RabbitMQ connection error",
            rootCause: err?.message || "Lost connection to RabbitMQ broker",
            remediation: [
              "Check RABBITMQ_URL credentials and ensure the RabbitMQ container/broker is running.",
            ],
          })
        );
      });

      ch = await conn.createChannel();
      await ch.prefetch(10);
      await ch.assertExchange(DLX_EXCHANGE, "topic", { durable: true });
      await ch.assertExchange(EXCHANGE, "topic", { durable: true });

      for (const { queue, routingKey } of QUEUE_BINDINGS) {
        const dlq = `${queue}.dlq`;
        await ch.assertQueue(dlq, { durable: true });
        await ch.bindQueue(dlq, DLX_EXCHANGE, routingKey);
        await ch.assertQueue(queue, {
          durable: true,
          arguments: {
            "x-dead-letter-exchange": DLX_EXCHANGE,
            "x-dead-letter-routing-key": routingKey,
          },
        });
        await ch.bindQueue(queue, EXCHANGE, routingKey);
      }

      mode = "live";
      obs?.logEvent("info", "rabbitmq.ready", { exchange: EXCHANGE, queues: QUEUE_BINDINGS.length });
    } catch (err) {
      obs?.recordDiagnostic(
        createDiagnostic({
          code: "ORBIT_RABBITMQ_FALLBACK",
          severity: "warn",
          subsystem: "rabbitmq",
          sourceFile: "server/services/rabbitmq.mjs",
          summary: "RabbitMQ unreachable; using in-process async event queue.",
          rootCause: err instanceof Error ? err.message : "RabbitMQ connect failed",
          remediation: [
            "Start RabbitMQ via docker compose or unset RABBITMQ_URL for local single-node dev.",
          ],
        })
      );
      try {
        await ch?.close();
        await conn?.close();
      } catch {
        // ignore
      }
      ch = null;
      conn = null;
      mode = "fallback";
    }
  }

  return {
    mode,

    async publishEvent(routingKey, payload) {
      publishedCount += 1;
      const envelope = {
        routingKey,
        emittedAt: new Date().toISOString(),
        payload,
      };
      if (mode === "live" && ch) {
        try {
          ch.publish(EXCHANGE, routingKey, Buffer.from(JSON.stringify(envelope)), {
            persistent: true,
            contentType: "application/json",
          });
          return true;
        } catch (err) {
          obs?.recordDiagnostic(
            createDiagnostic({
              code: "ORBIT_RABBITMQ_PUBLISH_ERR",
              severity: "error",
              subsystem: "rabbitmq",
              sourceFile: "server/services/rabbitmq.mjs",
              summary: `Failed publishing ${routingKey}`,
              rootCause: err instanceof Error ? err.message : "Publish failed",
              remediation: ["Inspect RabbitMQ broker health and channel state."],
              context: { routingKey },
            })
          );
          return false;
        }
      }

      // Graceful async in-process dispatch when RabbitMQ is not configured
      const handler = fallbackHandlers.get(routingKey);
      if (handler) {
        setImmediate(async () => {
          try {
            await handler(envelope.payload);
            consumedCount += 1;
          } catch (err) {
            obs?.recordDiagnostic(
              createDiagnostic({
                code: "ORBIT_WORKER_JOB_ERR",
                severity: "error",
                subsystem: "rabbitmq",
                sourceFile: "server/services/rabbitmq.mjs",
                summary: `In-process worker failed for ${routingKey}`,
                rootCause: err instanceof Error ? err.message : "Worker exception",
                remediation: ["Check server/worker.mjs handler for this routing key."],
                context: { routingKey },
              })
            );
          }
        });
      }
      return true;
    },

    async startConsumers(handlers = {}) {
      for (const { queue, routingKey } of QUEUE_BINDINGS) {
        const fn = handlers[routingKey];
        if (typeof fn !== "function") continue;
        fallbackHandlers.set(routingKey, fn);

        if (mode === "live" && ch) {
          await ch.consume(queue, async (msg) => {
            if (!msg) return;
            try {
              const parsed = JSON.parse(msg.content.toString("utf8"));
              await fn(parsed.payload ?? parsed);
              consumedCount += 1;
              ch.ack(msg);
            } catch (err) {
              obs?.recordDiagnostic(
                createDiagnostic({
                  code: "ORBIT_RABBITMQ_CONSUME_ERR",
                  severity: "error",
                  subsystem: "rabbitmq",
                  sourceFile: "server/services/rabbitmq.mjs",
                  summary: `Queue consumer failed on ${queue}`,
                  rootCause: err instanceof Error ? err.message : "Consumer error",
                  remediation: [
                    `Inspect dead-letter queue ${queue}.dlq and fix handler in server/worker.mjs.`,
                  ],
                  context: { queue, routingKey },
                })
              );
              // Dead-letter immediately to avoid poison-message infinite requeue loop
              ch.nack(msg, false, false);
            }
          });
        }
      }
    },

    async healthCheck() {
      return {
        status: "ok",
        mode,
        details: {
          exchange: EXCHANGE,
          publishedCount,
          consumedCount,
        },
      };
    },

    async close() {
      try {
        await ch?.close();
        await conn?.close();
      } catch {
        // ignore
      }
    },
  };
}
