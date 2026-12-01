// All cockpit inputs, including region names, are loaded through one request-scoped
// PostgreSQL Client. withPostgresClient owns connection cleanup in its finally.
export function readCockpitSnapshot(withClient, readers) {
  return withClient(async (client) => {
    await client.query("BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY");
    try {
      const reconciliations = await readers.reconciliations(client);
      const differences = await readers.differences(client);
      const followups = await readers.followups(client);
      const materials = await readers.materials(client);
      const regionNames = await readers.regionNames(client);
      await client.query("COMMIT");
      return { reconciliations, differences, followups, materials, regionNames };
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    }
  });
}
