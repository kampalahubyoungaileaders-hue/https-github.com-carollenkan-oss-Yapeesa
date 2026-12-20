FROM apache/fineract:1.12.0 AS upstream

FROM eclipse-temurin:21-jdk AS cashier-build
COPY --from=upstream /app/ /fineract/
COPY CashierTransactionDataValidator.java /source/
# Compile against the exact released dependencies and replace only this
# validator in its original module. Keep the released runtime and entrypoint.
RUN set -eu; \
    branch="$(find /fineract/libs -name 'fineract-branch-*.jar')"; \
    test -f "$branch"; \
    class=org/apache/fineract/organisation/teller/data/CashierTransactionDataValidator.class; \
    jar tf "$branch" | grep -Fx "$class"; \
    javac --release 21 -cp '/fineract/classes:/fineract/resources:/fineract/libs/*' \
      -d /compiled /source/CashierTransactionDataValidator.java; \
    mkdir /cashier-module; \
    cp "$branch" /cashier-module/; \
    jar --update --file "/cashier-module/$(basename "$branch")" -C /compiled "$class"

FROM upstream
COPY --from=cashier-build /cashier-module/ /app/libs/
