import { Link } from "react-router";

export function NotFound() {
  return (
    <section className="pt-20">
      <p className="kicker">404</p>
      <h1 className="mt-2 font-serif text-5xl">This page is not in today's edition.</h1>
      <p className="mt-6">
        <Link to="/" className="text-teal underline">
          Back to the front page
        </Link>
      </p>
    </section>
  );
}
