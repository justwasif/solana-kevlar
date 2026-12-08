export default function Page({ searchParams }: { searchParams: Promise<{ country?: string }> }) {
  return <Blocked searchParams={searchParams} />;
}

async function Blocked({ searchParams }: { searchParams: Promise<{ country?: string }> }) {
  const params = await searchParams;
  const country = params.country ?? "your region";
  return (
    <section className="card">
      <h2>Not available</h2>
      <p>
        Kevlar does not offer this product in the United States, the United Kingdom, or Canada.
        The request was tagged {country}. This check is only as good as the country header the host sends.
      </p>
    </section>
  );
}
