-- 080: A Library document can be in several categories (e.g. Policies and Rules). categories holds
-- them in order; category stays as the first one, for anything that reads a single category (the
-- default Marina Documents section when publishing, the move from the Board page).

alter table public.lib_docs add column if not exists categories text[] not null default '{}';
update public.lib_docs set categories = array[category] where cardinality(categories) = 0;
alter table public.lib_docs add constraint lib_docs_categories_check check (
  cardinality(categories) between 1 and 11
  and categories <@ array['bylaws','rules','policies','financials','insurance','permits','contracts','forms','minutes','plans','other']);
grant insert (categories), update (categories) on public.lib_docs to authenticated;

-- Keep the two in step: categories without repeats, in the order given; category = the first.
-- Something that sets only category (older code) puts it first and keeps the rest.
create or replace function public.lib_docs_cats() returns trigger
language plpgsql set search_path = '' as $$
begin
  if tg_op = 'UPDATE' and new.category is distinct from old.category and new.categories is not distinct from old.categories then
    new.categories := array[new.category] || array_remove(old.categories, new.category);
  end if;
  if cardinality(coalesce(new.categories, '{}')) = 0 then new.categories := array[new.category]; end if;
  new.categories := array(select c from unnest(new.categories) with ordinality u(c, i) where c is not null group by c order by min(i));
  new.category := new.categories[1];
  return new;
end $$;
drop trigger if exists lib_docs_cats on public.lib_docs;
create trigger lib_docs_cats before insert or update on public.lib_docs
  for each row execute function public.lib_docs_cats();

create or replace function public.lib_cat_label(p text) returns text
language sql immutable set search_path = '' as $$
  select case p when 'bylaws' then 'Bylaws' when 'rules' then 'Rules & Regulations' when 'policies' then 'Policies'
    when 'financials' then 'Financials' when 'insurance' then 'Insurance' when 'permits' then 'Permits'
    when 'contracts' then 'Contracts' when 'forms' then 'Forms' when 'minutes' then 'Minutes'
    when 'plans' then 'Plans & Projects' else 'Other' end
$$;

create or replace function public.lib_log_categories() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  perform public.lib_log(new.id, 'categories',
    (select string_agg(public.lib_cat_label(c), ', ' order by i) from unnest(new.categories) with ordinality u(c, i)));
  return null;
end $$;
drop trigger if exists lib_docs_categories on public.lib_docs;
create trigger lib_docs_categories after update of categories, category on public.lib_docs
  for each row when (new.categories is distinct from old.categories)
  execute function public.lib_log_categories();
